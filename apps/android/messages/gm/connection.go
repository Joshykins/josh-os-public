// Package gm contains the shared transport checks for Android and the hosted bridge.
package gm

import (
	"errors"
	"sync"
	"time"

	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/events"
	pb "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

type Request struct {
	Op, Number, Chat, Transaction, Text string
	Message, Expected, Emoji            string
	Expires                             int64
	MediaID                             string
	MediaKey                            []byte

	JPEG   []byte
	Before int64
	Anchor string
}
type Result struct {
	More  bool   `json:"more,omitempty"`
	State string `json:"state"`

	Chats  []chat            `json:"chats,omitempty"`
	Typing map[string]string `json:"typing,omitempty"`
	Dirty  []string          `json:"dirty,omitempty"`
	Rows   []row             `json:"rows,omitempty"`
	ID     string            `json:"id,omitempty"`
	RCS    bool              `json:"rcs,omitempty"`
}

type typingState struct {
	number string
	until  time.Time
}

type Connection struct {
	typing map[string]typingState

	mu      sync.Mutex // libgm calls back on its listener thread
	dirty   map[string]bool
	sims    map[string]*pb.SIMCard
	pending string
	echo    chan *pb.Message
}

func (c *Connection) Event(event any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	switch e := event.(type) {
	case *pb.TypingData:
		id, peer := e.GetConversationID(), e.GetUser().GetNumber()
		if !identifier.MatchString(id) {
			return
		}
		if e.GetType() != pb.TypingTypes_STARTED_TYPING || !number.MatchString(peer) {
			delete(c.typing, id)
		} else {
			if c.typing == nil {
				c.typing = make(map[string]typingState)
			}
			c.typing[id] = typingState{peer, time.Now().Add(12 * time.Second)}
		}
	case *pb.Settings:
		if e.SIMCards != nil {
			clear(c.sims)
		}
		for _, sim := range e.GetSIMCards() {
			c.sims[sim.GetSIMParticipant().GetID()] = sim
		}
	case *libgm.WrappedMessage:
		c.dirty[e.GetConversationID()] = true
		if !outgoing(e.Message) {
			delete(c.typing, e.GetConversationID())
		}
		if c.pending != "" && e.GetTmpID() == c.pending && outgoing(e.Message) {
			select {
			case c.echo <- e.Message:
			default:
			}
		}
	case *pb.Conversation:
		c.dirty[e.GetConversationID()] = true
	}
}

// Called under mu. Typing is ephemeral even if the stop event is lost.
func (c *Connection) typers(now time.Time) map[string]string {
	active := make(map[string]string)
	for chat, state := range c.typing {
		if now.Before(state.until) {
			active[chat] = state.number
		} else {
			delete(c.typing, chat)
		}
	}
	return active
}

func Failed(err error) Result {
	switch {
	case errors.Is(err, events.ErrAttestationRequired):
		return Result{State: "verification"}
	case errors.Is(err, events.ErrInvalidCredentials), errors.Is(err, libgm.ErrIncorrectEmoji), errors.Is(err, libgm.ErrPairingCancelled):
		return Result{State: "login"}
	case errors.Is(err, libgm.ErrNoDevicesFound):
		return Result{State: "noPhone"}
	}
	return Result{State: "unavailable"}
}
func New() *Connection {
	return &Connection{dirty: map[string]bool{}, sims: map[string]*pb.SIMCard{}}
}
func (c *Connection) Changes(fresh bool) Result {
	c.mu.Lock()
	defer c.mu.Unlock()
	res := Result{State: "ready"}
	if fresh {
		res.State = "connected"
	}
	for id := range c.dirty {
		res.Dirty = append(res.Dirty, id)
	}
	clear(c.dirty)
	res.Typing = c.typers(time.Now())
	return res
}
