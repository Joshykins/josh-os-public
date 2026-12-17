// Package linked serves the owner's Texts view over a private Unix socket.
// The upstream bridge retains exclusive ownership of login and reconnects.
package linked

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/events"
	p "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

type Source struct {
	Identity string // digest of owner, login and pairing
	Client   Phone
	SIMs     func() []*p.SIMCard
}
type grant struct {
	Identity string
	Scope    string
}

type status struct {
	State   string `json:"state"`
	Account string `json:"account"`
}

type app struct {
	dir     string
	lookup  func() Source
	mu      sync.Mutex
	current *link
	granted grant
	blocked Phone
}

type link struct {
	ctx        context.Context
	cancel     context.CancelFunc
	phone      Phone
	sims       func() []*p.SIMCard
	scope      string
	generation atomic.Uint64
	requests   sync.Mutex
	cache      map[string]cacheEntry
	refs       map[string]mediaRef
	typing     sync.Map
}

func New(dir string, lookup func() Source) (*app, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	a := &app{dir: dir, lookup: lookup}
	data, err := os.ReadFile(filepath.Join(dir, "access"))
	if errors.Is(err, os.ErrNotExist) {
		return a, nil
	}
	if err != nil || json.Unmarshal(data, &a.granted) != nil || uuid.Validate(a.granted.Scope) != nil || a.granted.Identity == "" {
		return nil, errors.New("cannot load linked Messages grant")
	}
	return a, nil
}

func (a *app) reset() {
	if a.current != nil {
		a.current.cancel()
		a.current = nil
	}
}

// Check the live owner on every request, even a cache hit. A new Google
// pairing requires explicit consent and gets a new namespace for all IDs.
func (a *app) resolve(path string) (status, *link, *problem) {
	a.mu.Lock()
	defer a.mu.Unlock()
	file := filepath.Join(a.dir, "access")
	if path == "POST /api/gm/disconnect" {
		if err := os.Remove(file); err != nil && !errors.Is(err, os.ErrNotExist) {
			return status{}, nil, fail(500, "Couldn’t disable hosted access.")
		}
		a.reset()
		a.granted = grant{}
		return status{State: "unpaired"}, nil, nil
	}
	// The UI uses this opaque value to clear stale state after a new grant.
	var account string
	if a.granted.Scope != "" {
		sum := sha256.Sum256([]byte(a.granted.Scope))
		account = encoding.EncodeToString(sum[:16])
	}
	src := a.lookup()
	pair := path == "POST /api/gm/pair"
	if src.Client == nil || src.Identity == "" || src.Client == a.blocked {
		a.reset()
		if pair {
			return status{}, nil, unavailable
		}
		return status{State: "offline", Account: account}, nil, nil
	}
	if a.current != nil && (src.Client != a.current.phone || src.Identity != a.granted.Identity) {
		a.reset()
	}
	if a.granted.Identity != src.Identity {
		if !pair {
			return status{State: "unpaired"}, nil, nil
		}
		g := grant{src.Identity, uuid.NewString()}
		data, _ := json.Marshal(g)
		if err := atomicWrite(a.dir, "access", data); err != nil {
			return status{}, nil, fail(500, "Couldn’t enable hosted access.")
		}
		a.granted = g
	}
	if a.current == nil {
		ctx, cancel := context.WithCancel(context.Background())
		a.current = &link{ctx: ctx, cancel: cancel, phone: src.Client, sims: src.SIMs, scope: a.granted.Scope, cache: make(map[string]cacheEntry)}
	}
	return status{State: "ready", Account: account}, a.current, nil
}

func (a *app) Event(client Phone, event any) {
	a.mu.Lock()
	defer a.mu.Unlock()
	l := a.current
	if l == nil || l.phone != client {
		return
	}
	if typing, ok := event.(*p.TypingData); ok {
		id := typing.GetConversationID()
		if id == "" {
			id = typing.GetSomeKindOfGroupID().GetConversationID()
		}
		if id != "" && typing.GetType() == p.TypingTypes_STARTED_TYPING {
			l.typing.Store(id, time.Now().Add(8*time.Second))
		} else {
			l.typing.Delete(id)
		}
		return
	}
	switch v := event.(type) {
	case *libgm.WrappedMessage:
		l.typing.Delete(v.GetConversationID())
	case *events.AccountChange:
		if v.IsFake {
			return
		}
		a.blocked = client
		a.reset()
	case *events.GaiaLoggedOut, *events.ListenFatalError:
		a.reset()
	case *p.Conversation, *p.Settings, *p.Message, *events.ListenRecovered:
	default:
		return
	}
	l.generation.Add(1)
}

func atomicWrite(dir, name string, data []byte) error {
	f, err := os.CreateTemp(dir, ".writing-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err = os.Rename(f.Name(), filepath.Join(dir, name)); err != nil {
		return err
	}
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
