package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"os.josh/messages/gm"
)

type transport interface {
	gm.API
	DownloadMedia(context.Context, string, []byte) (io.ReadCloser, error)
}
type backend struct {
	account string
	client  transport
	link    *gm.Connection
	fresh   *bool
}
type gateway struct {
	dir    string
	mu     sync.Mutex
	lookup func() *backend
}
type binding struct {
	Device  string
	Account string
}
type invitation struct {
	Hash    string
	Expires int64
}

func digest(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}
func same(a, b string) bool {
	return len(a) == 64 && subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}
func read(path string, value any) bool {
	data, err := os.ReadFile(path)
	return err == nil && json.Unmarshal(data, value) == nil
}

// Atomic create-only writes. A crash must never leave a partially valid grant.
func create(path string, value any) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".new-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if err = json.NewEncoder(f).Encode(value); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = os.Link(f.Name(), path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
func admin(dir, op string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	invite, device := filepath.Join(dir, "invite"), filepath.Join(dir, "device")
	if err := os.Remove(invite); err != nil && !os.IsNotExist(err) {
		return err
	}
	if op == "revoke" {
		if err := os.Remove(device); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if _, err := os.Stat(device); !os.IsNotExist(err) {
		return errors.New("device already linked, revoke before replacing")
	}
	var secret [10]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return err
	}
	code := base32.StdEncoding.EncodeToString(secret[:])
	if err := create(invite, invitation{digest(code), time.Now().Add(5 * time.Minute).Unix()}); err != nil {
		return err
	}
	fmt.Printf("One-time Josh OS code, valid for five minutes: %s-%s-%s-%s\n", code[:4], code[4:8], code[8:12], code[12:])
	return nil
}

func respond(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func state(w http.ResponseWriter, status int, value string) {
	respond(w, status, gm.Result{State: value})
}
func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method == "GET" && r.URL.Path == "/healthz" {
		state(w, 200, "running")
		return
	}
	if r.Method != "POST" || r.Header.Get("Origin") != "" || r.URL.RawQuery != "" || (r.URL.Path != "/v1/pair" && r.URL.Path != "/v1/messages") {
		state(w, 404, "invalid")
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if _, err := hex.DecodeString(token); !ok || len(token) != 64 || err != nil {
		state(w, 401, "denied")
		return
	}
	decode := func(v any) bool {
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512*1024))
		d.DisallowUnknownFields()
		return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
	}
	// One owner and one Android client. Serialize pairing, dispatch and revocation.
	g.mu.Lock()
	defer g.mu.Unlock()
	if r.Context().Err() != nil {
		return
	}
	device := filepath.Join(g.dir, "device")
	var b binding
	if r.URL.Path == "/v1/pair" {
		var q struct{ Code string }
		path := filepath.Join(g.dir, "invite")
		var ticket invitation
		if !decode(&q) || !read(path, &ticket) || ticket.Expires <= time.Now().Unix() || !same(ticket.Hash, digest(q.Code)) {
			state(w, 403, "expired")
			return
		}
		current := g.lookup()
		if current == nil {
			state(w, 409, "login")
			return
		}
		if os.Remove(path) != nil || create(device, binding{digest(token), current.account}) != nil {
			state(w, 409, "changed")
			return
		}
		state(w, 200, "paired")
		return
	}
	if !read(device, &b) || !same(b.Device, digest(token)) {
		state(w, 401, "denied")
		return
	}
	var q gm.Request
	if !decode(&q) {
		state(w, 400, "invalid")
		return
	}
	if q.Op == "unlink" {
		if os.Remove(device) != nil {
			state(w, 409, "changed")
			return
		}
		state(w, 200, "off")
		return
	}
	current := g.lookup()
	if current == nil || !same(b.Account, current.account) {
		state(w, 409, "login")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	switch q.Op {
	case "changes":
		report := current.link.Changes(*current.fresh)
		*current.fresh = false
		respond(w, 200, report)
		return
	case "send", "react":
		// A timeout can mean the phone already sent the message. Never reissue
		// an approved transaction, including across proxy retries and restarts.
		id, err := uuid.Parse(q.Transaction)
		if err != nil || id == uuid.Nil || id.String() != q.Transaction {
			state(w, 400, "invalid")
			return
		}
		if create(filepath.Join(g.dir, "claims", id.String()), time.Now().Unix()) != nil {
			state(w, 409, "unknown")
			return
		}
	case "download":
		download(ctx, w, current.client, token, q)
		return
	case "page", "list":
	default:
		state(w, 400, "invalid")
		return
	}
	result := current.link.Execute(ctx, current.client, q)
	// Return a device-specific reference, never a media decryption key.
	for i := range result.Rows {
		for j := range result.Rows[i].Parts {
			part := &result.Rows[i].Parts[j]
			if len(part.Key) > 0 {
				part.Key = mediaCipher(token).Seal(nil, nil, part.Key, []byte(part.MediaID))
			}
		}
	}
	respond(w, 200, result)
}

func mediaCipher(token string) cipher.AEAD {
	key := sha256.Sum256([]byte("josh-media-v1\x00" + token))
	block, _ := aes.NewCipher(key[:])
	aead, _ := cipher.NewGCMWithRandomNonce(block)
	return aead
}
func download(ctx context.Context, w http.ResponseWriter, c transport, token string, q gm.Request) {
	key, err := mediaCipher(token).Open(nil, nil, q.MediaKey, []byte(q.MediaID))
	if err != nil || q.MediaID == "" {
		state(w, 400, "invalid")
		return
	}
	reader, err := c.DownloadMedia(ctx, q.MediaID, key)
	if err != nil {
		state(w, 404, "missing")
		return
	}
	defer reader.Close()
	const max = 32 << 20
	data, err := io.ReadAll(io.LimitReader(reader, max+1))
	if err != nil || len(data) == 0 || len(data) > max {
		state(w, 404, "missing")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", fmt.Sprint(len(data)))
	_, _ = w.Write(data)
}
