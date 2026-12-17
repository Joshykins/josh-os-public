package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	pb "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
	"os.josh/messages/gm"
)

const peer = "+12025550123"
const code = "AABBCCDD22334455"

var token = strings.Repeat("a", 64)

type fake struct {
	transport
	link  *gm.Connection
	sms   bool
	calls int
}

func (f *fake) GetConversation(_ context.Context, id string) (*pb.Conversation, error) {
	return &pb.Conversation{ConversationID: id, DefaultOutgoingID: "5", Type: pb.ConversationType_RCS, Status: pb.ConversationStatus_ACTIVE,
		Participants: []*pb.Participant{{IsVisible: true, ID: &pb.SmallInfo{Number: peer, ParticipantID: "1"}}},
		SimCard:      &pb.SIMCard{SIMParticipant: &pb.SIMParticipant{ID: "5"}, RCSChats: &pb.RCSChats{Enabled: true}, SIMData: &pb.SIMData{SIMPayload: &pb.SIMPayload{SIMNumber: 1}}}}, nil
}
func (f *fake) SendMessage(_ context.Context, req *pb.SendMessageRequest) (*pb.SendMessageResponse, error) {
	f.calls++
	if !req.ForceRCS {
		panic("unforced send")
	}
	m := &pb.Message{ConversationID: req.ConversationID, MessageID: "33", TmpID: req.TmpID, Type: 4, MessageStatus: &pb.MessageStatus{Status: pb.MessageStatusType_OUTGOING_COMPLETE}}
	if f.sms {
		m.Type = 1
	}
	f.link.Event(&libgm.WrappedMessage{Message: m})
	return &pb.SendMessageResponse{Status: pb.SendMessageResponse_SUCCESS}, nil
}
func (f *fake) FetchMessages(context.Context, string, int64, *pb.Cursor) (*pb.ListMessagesResponse, error) {
	return &pb.ListMessagesResponse{}, nil
}
func (f *fake) DownloadMedia(_ context.Context, id string, key []byte) (io.ReadCloser, error) {
	if id != "example" || string(key) != "secret" {
		panic("unverified media")
	}
	return io.NopCloser(strings.NewReader("picture")), nil
}
func setup(t *testing.T) (*gateway, *backend, *fake) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "claims"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := create(filepath.Join(dir, "invite"), invitation{digest(code), time.Now().Unix() + 60}); err != nil {
		t.Fatal(err)
	}
	fresh := true
	f := &fake{link: gm.New()}
	b := &backend{account: digest("owner"), link: f.link, client: f, fresh: &fresh}
	return &gateway{dir: dir, lookup: func() *backend { return b }}, b, f
}
func call(g *gateway, path, key string, req any) *httptest.ResponseRecorder {
	data, _ := json.Marshal(req)
	r := httptest.NewRequest("POST", path, bytes.NewReader(data))
	r.Header.Set("Authorization", "Bearer "+key)
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	return w
}
func check(t *testing.T, g *gateway, req any, want string) {
	t.Helper()
	w := call(g, "/v1/messages", token, req)
	var res gm.Result
	if json.Unmarshal(w.Body.Bytes(), &res) != nil || res.State != want {
		t.Fatalf("expected %s, got %s", want, w.Body.String())
	}
}
func pair(t *testing.T, g *gateway) {
	t.Helper()
	if w := call(g, "/v1/pair", token, map[string]string{"code": code}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
}
func TestBinding(t *testing.T) {
	g, b, _ := setup(t)
	q := gm.Request{Op: "changes"}
	check(t, g, q, "denied")
	login := g.lookup
	g.lookup = func() *backend { return nil }
	if w := call(g, "/v1/pair", token, map[string]string{"code": code}); w.Code != 409 {
		t.Fatal("missing login accepted")
	}
	g.lookup = login
	pair(t, g)
	if w := call(g, "/v1/pair", strings.Repeat("b", 64), map[string]string{"code": code}); w.Code != 403 {
		t.Fatal("reused invite")
	}
	check(t, g, q, "connected")
	check(t, g, q, "ready")
	check(t, g, map[string]string{"op": "changes", "session": "test"}, "invalid")
	check(t, g, gm.Request{Op: "pair"}, "invalid")
	b.account = digest("replacement")
	check(t, g, q, "login")
	check(t, g, gm.Request{Op: "unlink"}, "off")
	check(t, g, q, "denied")
}
func TestNoSendReplayOrDowngrade(t *testing.T) {
	g, _, f := setup(t)
	pair(t, g)
	q := gm.Request{Op: "send", Transaction: uuid.NewString(), Chat: "7", Number: peer, Text: "local fixture"}
	check(t, g, q, "sent")
	restarted := &gateway{dir: g.dir, lookup: g.lookup}
	check(t, restarted, q, "unknown")
	q.Transaction = uuid.NewString()
	f.sms = true
	check(t, restarted, q, "unknown")
	q.Transaction = uuid.NewString()
	q.Number = "+12025550124"
	check(t, restarted, q, "changed")
	if f.calls != 2 {
		t.Fatal(f.calls)
	}
}
func TestMediaReferences(t *testing.T) {
	g, _, _ := setup(t)
	pair(t, g)
	q := gm.Request{Op: "download", MediaID: "example", MediaKey: mediaCipher(token).Seal(nil, nil, []byte("secret"), []byte("example"))}
	if w := call(g, "/v1/messages", token, q); w.Body.String() != "picture" {
		t.Fatal("download failed")
	}
	q.MediaID = "other"
	check(t, g, q, "invalid")
}
func TestExpiredInviteAndBrowser(t *testing.T) {
	g, _, _ := setup(t)
	path := filepath.Join(g.dir, "invite")
	if os.Remove(path) != nil || create(path, invitation{digest(code), 1}) != nil {
		t.Fatal("fixture")
	}
	if w := call(g, "/v1/pair", token, map[string]string{"code": code}); w.Code != 403 {
		t.Fatal("expired invite accepted")
	}
	r := httptest.NewRequest("POST", "/v1/messages", nil)
	r.Header.Set("Origin", "https://web.example")
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	if w.Code != 404 {
		t.Fatal("browser request")
	}
}
