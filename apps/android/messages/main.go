// The only caller is the native Android app. No listener, IPC endpoint, or
// network path from Josh OS to the Google session or unfiltered messages.
package main

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"sync"
	"syscall"
	"time"

	"os.josh/messages/gm"

	"github.com/rs/zerolog"
	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/events"
	"go.mau.fi/util/exhttp"
	"google.golang.org/protobuf/proto"
)

func main() {}

type request struct {
	gm.Request
	Session []byte
	FD      int
}
type result struct {
	gm.Result
	Session []byte `json:"session,omitempty"`
}
type connection struct {
	*gm.Connection
	client *libgm.Client
	ctx    context.Context
	stop   context.CancelFunc
}

func connect(auth *libgm.AuthData) *connection {
	ctx, stop := context.WithCancel(context.Background())
	client := libgm.NewClient(auth, nil, zerolog.Nop(), exhttp.SensibleClientSettings.WithGlobalTimeout(18*time.Second))
	client.BrowserDetails = proto.CloneOf(client.BrowserDetails)
	client.BrowserDetails.OS = "Josh OS"
	client.SetPingInterval(15 * time.Minute)
	c := &connection{client: client, ctx: ctx, stop: stop, Connection: gm.New()}
	client.SetEventHandler(func(evt any) {
		switch evt.(type) {
		case *events.GaiaLoggedOut, *events.ListenFatalError:
			stop()
		default:
			c.Event(evt)
		}
	})
	return c
}

var lock sync.Mutex
var active *connection

func closeClient() {
	if active != nil {
		active.stop()
		active.client.Disconnect()
		active = nil
	}
}
func call(data []byte) (out []byte) {
	lock.Lock()
	defer lock.Unlock()
	// Never send library errors, payloads, or panic contents to Android logs.
	defer func() {
		if recover() != nil {
			closeClient()
			out = []byte(`{"state":"unknown"}`)
		}
	}()
	var r request
	if json.Unmarshal(data, &r) != nil {
		return []byte(`{"state":"invalid"}`)
	}
	response := run(r)
	out, err := json.Marshal(response)
	if err != nil {
		return []byte(`{"state":"unavailable"}`)
	}
	return out
}
func run(r request) result {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	switch r.Op {
	case "close":
		closeClient()
		return result{Result: gm.Result{State: "off"}}
	case "list", "page", "send", "react", "changes", "download":
	default:
		return result{Result: gm.Result{State: "invalid"}}
	}
	if active != nil && active.ctx.Err() != nil {
		closeClient()
	}
	fresh := active == nil
	if fresh {
		auth := &libgm.AuthData{}
		if json.Unmarshal(r.Session, auth) != nil || auth.Mobile == nil || auth.Browser == nil || !auth.IsGoogleAccount() || !auth.HasCookies() {
			return result{Result: gm.Result{State: "login"}}
		}
		active = connect(auth)
		if err := active.client.Connect(active.ctx); err != nil {
			closeClient()
			return result{Result: gm.Failed(err)}
		}
		// postConnect activates the session asynchronously.
		select {
		case <-time.After(4 * time.Second):
		case <-active.ctx.Done():
			closeClient()
			return result{Result: gm.Result{State: "login"}}
		}
	}
	var res result
	if r.Op == "download" {
		res = active.download(ctx, r)
	} else if r.Op == "changes" {
		res.Result = active.Changes(fresh)
	} else {
		res.Result = active.Execute(ctx, active.client, r.Request)
	}
	res.Session, _ = json.Marshal(active.client.AuthData)
	if res.State == "unavailable" || res.State == "login" {
		closeClient()
	}
	return res
}

// FD is a private, already unlinked file opened by Android. No path, URL,
// key or file descriptor ever comes from the Josh OS server.
func (c *connection) download(ctx context.Context, r request) result {
	if r.FD < 3 || r.MediaID == "" || len(r.MediaKey) == 0 {
		return result{Result: gm.Result{State: "invalid"}}
	}
	fd, err := syscall.Dup(r.FD)
	if err != nil {
		return result{Result: gm.Result{State: "invalid"}}
	}
	file := os.NewFile(uintptr(fd), "media")
	defer file.Close()
	reader, err := c.client.DownloadMedia(ctx, r.MediaID, r.MediaKey)
	if err != nil {
		return result{Result: gm.Result{State: "missing"}}
	}
	defer reader.Close()
	const limit = 32 << 20
	n, err := io.Copy(file, io.LimitReader(reader, limit+1))
	if err != nil || n == 0 || n > limit {
		return result{Result: gm.Result{State: "missing"}}
	}
	return result{Result: gm.Result{State: "ready"}}
}
