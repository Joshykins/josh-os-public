package linked

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	p "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

// Narrow boundary for tests. Only libgm has access to Google's session.
type Phone interface {
	ListConversations(context.Context, *p.ListConversationsRequest) (*p.ListConversationsResponse, error)
	GetConversation(context.Context, string) (*p.Conversation, error)
	GetOrCreateConversation(context.Context, *p.GetOrCreateConversationRequest) (*p.GetOrCreateConversationResponse, error)
	FetchMessages(context.Context, string, int64, *p.Cursor) (*p.ListMessagesResponse, error)
	MarkRead(context.Context, string, string) error
	SendReaction(context.Context, *p.SendReactionRequest) (*p.SendReactionResponse, error)
	SendMessage(context.Context, *p.SendMessageRequest) (*p.SendMessageResponse, error)
	UploadMedia(context.Context, []byte, string, string) (*p.MediaContent, error)
	DownloadMedia(context.Context, string, []byte) (io.ReadCloser, error)
	GetFullSizeImage(context.Context, string, string) (*p.Message, error)
}

type problem struct {
	code  int
	Error string `json:"error"`
}

func fail(code int, detail string) *problem { return &problem{code, detail} }

var invalid = fail(400, "Check the conversation, recipient or message.")
var unavailable = fail(503, "Google Messages did not respond. Check your phone.")
var unknown = fail(409, "Send outcome unknown. Check Google Messages before sending again.")

func write(w http.ResponseWriter, data any, e *problem) {
	w.Header().Set("Content-Type", "application/json")
	if e != nil {
		w.WriteHeader(e.code)
		data = e
	}
	_ = json.NewEncoder(w).Encode(data)
}

type command struct {
	ID          string   `json:"id"`
	ExpectedRCS *bool    `json:"expectedRcs"`
	Numbers     []string `json:"numbers"`
	Chat        string   `json:"chat"`
	Message     string   `json:"message"`
	Text        string   `json:"text"`
	File        *upload  `json:"file"`
	ReplyTo     string   `json:"replyTo"`
	Emoji       string   `json:"emoji"`
}

func (a *app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox")
	path := r.Method + " " + r.URL.Path
	var cmd command
	if r.Method == "POST" {
		size := int64(16 << 10)
		if path == "POST /api/gm/send" {
			size = 36 << 20
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, size))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&cmd) != nil || decoder.Decode(new(any)) != io.EOF {
			write(w, nil, invalid)
			return
		}
	}
	s, l, e := a.resolve(path)
	switch path {
	case "GET /api/gm/status":
		write(w, s, e)
		return
	case "POST /api/gm/pair", "POST /api/gm/disconnect":
		write(w, struct{}{}, e)
		return
	}
	if e != nil || s.State != "ready" || l == nil {
		write(w, nil, unavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 85*time.Second)
	defer cancel()
	stop := context.AfterFunc(l.ctx, cancel)
	defer stop()
	l.requests.Lock()
	if ctx.Err() != nil || l.ctx.Err() != nil {
		l.requests.Unlock()
		write(w, nil, unavailable)
		return
	}
	if path == "GET /api/gm/media" {
		ref, ok := l.refs[r.URL.Query().Get("id")]
		l.requests.Unlock()
		if !ok {
			write(w, nil, fail(404, "Refresh the conversation to reload this file."))
			return
		}
		if ref.previewImage != "" {
			servePreview(ctx, w, ref.previewImage)
			return
		}
		select {
		case mediaSlots <- struct{}{}:
			defer func() { <-mediaSlots }()
		case <-ctx.Done():
			write(w, nil, unavailable)
			return
		}
		l.download(ctx, w, r, ref)
		return
	}
	data, e := func() (any, *problem) {
		defer l.requests.Unlock()
		return a.run(ctx, l, path, r, cmd)
	}()
	if l.ctx.Err() != nil {
		write(w, nil, unavailable)
		return
	}
	write(w, data, e)
}

func (a *app) run(ctx context.Context, l *link, path string, r *http.Request, cmd command) (any, *problem) {
	switch path {
	case "GET /api/gm/chats", "GET /api/gm/messages":
		return l.pages(ctx, r)
	case "POST /api/gm/start":
		return l.start(ctx, cmd.Numbers)
	case "POST /api/gm/send", "POST /api/gm/react", "POST /api/gm/read":
		conv, e := l.conversation(ctx, cmd.Chat)
		if e != nil {
			return nil, e
		}
		defer l.generation.Add(1)
		if path == "POST /api/gm/send" {
			return a.send(ctx, l, conv, cmd)
		}
		target, ok := l.unpack(cmd.Message, conv.ConversationID)
		if !ok {
			return nil, invalid
		}
		if path == "POST /api/gm/read" {
			if l.phone.MarkRead(ctx, conv.ConversationID, target) != nil {
				return nil, unavailable
			}
		} else {
			sim := l.sim(conv)
			if sim == nil || len(cmd.Emoji) == 0 || len(cmd.Emoji) > 64 || !isRCS(conv) || conv.ReadOnly {
				return nil, invalid
			}
			out, err := l.phone.SendReaction(ctx, &p.SendReactionRequest{MessageID: target, ReactionData: p.MakeReactionData(cmd.Emoji), Action: p.SendReactionRequest_ADD, SIMPayload: sim})
			if err != nil || !out.GetSuccess() {
				return nil, fail(502, "Google Messages could not add the reaction.")
			}
		}
		return struct{}{}, nil
	}
	return nil, fail(404, "Unknown action.")
}
