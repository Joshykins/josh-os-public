package linked

import (
	"bytes"
	"context"

	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"go.mau.fi/mautrix-gmessages/pkg/libgm/events"
	p "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

type fakePhone struct {
	Phone
	conv          *p.Conversation
	sent          []*p.SendMessageRequest
	startCalls    int
	afterUpload   func()
	messages      []*p.Message
	lost          bool
	uploads       []string
	fetched       int
	read, reacted string
}

func (f *fakePhone) ListConversations(_ context.Context, r *p.ListConversationsRequest) (*p.ListConversationsResponse, error) {
	if r.Cursor != nil {
		return &p.ListConversationsResponse{Conversations: []*p.Conversation{{ConversationID: "11"}}}, nil
	}
	return &p.ListConversationsResponse{Cursor: &p.Cursor{LastItemID: "10"}, Conversations: []*p.Conversation{f.conv, {}}}, nil
}
func (f *fakePhone) GetConversation(context.Context, string) (*p.Conversation, error) {
	return f.conv, nil
}
func (f *fakePhone) GetOrCreateConversation(_ context.Context, req *p.GetOrCreateConversationRequest) (*p.GetOrCreateConversationResponse, error) {
	f.startCalls++
	if len(req.Numbers) > 1 && !req.GetCreateRCSGroup() {
		return &p.GetOrCreateConversationResponse{Status: p.GetOrCreateConversationResponse_CREATE_RCS}, nil
	}
	f.conv.IsGroupChat = len(req.Numbers) > 1
	return &p.GetOrCreateConversationResponse{Conversation: f.conv}, nil
}
func (f *fakePhone) FetchMessages(_ context.Context, id string, n int64, c *p.Cursor) (*p.ListMessagesResponse, error) {
	f.fetched++
	if c != nil {
		return &p.ListMessagesResponse{}, nil
	}
	return &p.ListMessagesResponse{Messages: f.messages, Cursor: &p.Cursor{LastItemID: "3", LastItemTimestamp: 1}}, nil
}
func (f *fakePhone) SendMessage(_ context.Context, req *p.SendMessageRequest) (*p.SendMessageResponse, error) {
	f.sent = append(f.sent, req)
	if f.lost {
		return nil, errors.New("secret failure detail")
	}
	return &p.SendMessageResponse{Status: p.SendMessageResponse_SUCCESS}, nil
}
func (f *fakePhone) MarkRead(_ context.Context, chat, msg string) error {
	f.read = chat + "/" + msg
	return nil
}
func (f *fakePhone) SendReaction(_ context.Context, r *p.SendReactionRequest) (*p.SendReactionResponse, error) {
	f.reacted = r.MessageID + r.ReactionData.Unicode
	return &p.SendReactionResponse{Success: true}, nil
}
func (f *fakePhone) UploadMedia(_ context.Context, b []byte, n, m string) (*p.MediaContent, error) {
	f.uploads = append(f.uploads, m)
	if f.afterUpload != nil {
		f.afterUpload()
	}
	return &p.MediaContent{MediaID: "google", MediaName: n, MimeType: m, Size: int64(len(b))}, nil
}
func (f *fakePhone) DownloadMedia(_ context.Context, id string, key []byte) (io.ReadCloser, error) {
	if id != "private-id" || string(key) != "private-key" {
		return nil, errors.New("bad reference")
	}
	return io.NopCloser(strings.NewReader("testfile")), nil
}

var rcs = true

func fixture(t *testing.T) (*app, *fakePhone) {
	t.Helper()
	f := &fakePhone{conv: &p.Conversation{ConversationID: "10", DefaultOutgoingID: "1", Name: "Test", Type: p.ConversationType_RCS, LatestMessage: &p.LatestMessage{DisplayContent: "login code 123456"}}}
	f.conv.SimCard = &p.SIMCard{SIMParticipant: &p.SIMParticipant{ID: "1"}, RCSChats: &p.RCSChats{Enabled: true}, SIMData: &p.SIMData{SIMPayload: &p.SIMPayload{Two: 2, SIMNumber: 1}}}
	a, err := New(t.TempDir(), func() Source { return Source{"one", f, func() []*p.SIMCard { return nil }} })
	if err != nil {
		t.Fatal(err)
	}
	if w := call(a, "pair", struct{}{}); w.Code != 200 {
		t.Fatal(w.Body)
	}
	return a, f
}
func call(a *app, route string, data any) *httptest.ResponseRecorder {
	verb := "GET"
	var b bytes.Buffer
	if data != nil {
		verb = "POST"
		_ = json.NewEncoder(&b).Encode(data)
	}
	r := httptest.NewRequest(verb, "/api/gm/"+route, &b)
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}
func TestSummaryUsesVisiblePeerForPixelMatching(t *testing.T) {
	a, f := fixture(t)
	f.conv.Name = ""
	peer := &p.Participant{IsVisible: true, FullName: "Pat", ID: &p.SmallInfo{ParticipantID: "2", Number: "+14155550101"}}
	hidden := &p.Participant{FullName: "Hidden", ID: &p.SmallInfo{ParticipantID: "3", Number: "+14155550102"}}
	self := &p.Participant{IsMe: true, IsVisible: true, ID: &p.SmallInfo{ParticipantID: "4", Number: "+14155550103"}}
	sim := &p.Participant{IsVisible: true, ID: &p.SmallInfo{ParticipantID: f.conv.DefaultOutgoingID, Number: "+14155550104"}}
	other := &p.Participant{IsVisible: true, FullName: "Sam", ID: &p.SmallInfo{ParticipantID: "5", Number: "+14155550105"}}
	for _, tc := range []struct {
		name   string
		people []*p.Participant
		group  bool
		want   string
	}{
		{"hidden last", []*p.Participant{peer, self, sim, hidden}, false, peer.ID.Number},
		{"hidden first", []*p.Participant{hidden, peer}, false, peer.ID.Number},
		{"no peer", []*p.Participant{hidden, self, sim}, false, ""},
		{"ambiguous", []*p.Participant{peer, other}, false, ""},
		{"group", []*p.Participant{peer}, true, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.conv.Participants, f.conv.IsGroupChat = tc.people, tc.group
			got := a.current.summary(f.conv)
			if got.Number != tc.want || strings.Contains(got.Name, "Hidden") || !got.RCS {
				t.Fatalf("unexpected chat summary: %+v", got)
			}
		})
	}
}

func TestChatStartAndScopedSend(t *testing.T) {
	a, f := fixture(t)
	for _, numbers := range [][]string{{"911"}, {"+14155550001", "bad"}, {"55555555", "55555555"}} {
		if call(a, "start", command{Numbers: numbers}).Code != 400 {
			t.Error("invalid recipient accepted")
		}
	}
	for _, numbers := range [][]string{{"+14155550001"}, {"+14155550001", "+14155550002"}} {
		resp := call(a, "start", command{Numbers: numbers})
		if resp.Code != 200 || !strings.Contains(resp.Body.String(), a.current.pack("10", "")) {
			t.Fatal(resp.Body)
		}
	}
	if f.startCalls != 3 || len(f.sent) != 0 {
		t.Fatal("chat creation sent a message or ran twice")
	}
	cmd := command{ExpectedRCS: &rcs, ID: uuid.NewString(), Chat: a.current.pack("10", ""), Text: "hello"}
	cmd.ReplyTo = a.current.pack("88", "12")
	if call(a, "send", cmd).Code != 409 {
		t.Fatal("accepted reply from another chat")
	}
	cmd.ReplyTo = a.current.pack("88", "10")
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			if resp := call(a, "send", cmd); resp.Code != 200 {
				t.Error(resp.Body)
			}
		})
	}
	wg.Wait()
	if len(f.sent) != 1 || f.sent[0].Reply.MessageID != "88" || f.sent[0].MessagePayload.MessageInfo[0].GetMessageContent().Content != "hello" || !f.sent[0].ForceRCS {
		t.Fatal("incorrect send")
	}
	cmd.Text = "different"
	if call(a, "send", cmd).Code != 409 {
		t.Fatal("reused ID")
	}
	a.current.scope = uuid.NewString()
	if call(a, "send", cmd).Code != 409 || len(f.sent) != 1 {
		t.Fatal("stale chat")
	}
}
func TestUncertainSendSurvivesRestart(t *testing.T) {
	a, f := fixture(t)
	f.lost = true
	cmd := command{ExpectedRCS: &rcs, ID: uuid.NewString(), Chat: a.current.pack("10", ""), Text: "unconfirmed"}
	w := call(a, "send", cmd)
	if w.Code != 409 || strings.Contains(w.Body.String(), "secret") {
		t.Fatal(w.Body)
	}
	b, other := fixture(t)
	b.dir = a.dir
	b.current.scope = a.current.scope
	if call(b, "send", cmd).Code != 409 || len(other.sent) != 0 {
		t.Fatal("duplicated an uncertain send")
	}
}
func incoming(id, text string, ts int64) *p.Message {
	return &p.Message{ConversationID: "10", MessageID: id, Timestamp: ts, MessageStatus: &p.MessageStatus{Status: p.MessageStatusType_INCOMING_COMPLETE}, MessageInfo: []*p.MessageInfo{{Data: &p.MessageInfo_MessageContent{MessageContent: &p.MessageContent{Content: text}}}}}
}
func TestReadAndPrivacy(t *testing.T) {
	a, f := fixture(t)
	m := incoming("2", "second", 5000)
	m.Type = 4
	m.MessageStatus.Status = p.MessageStatusType_OUTGOING_DELIVERED
	m.Reactions = []*p.ReactionEntry{{Data: p.MakeReactionData("❤️")}}
	m.MessageInfo = append(m.MessageInfo, &p.MessageInfo{Data: &p.MessageInfo_MediaContent{MediaContent: &p.MediaContent{MediaID: "private-id", DecryptionKey: []byte("private-key"), MimeType: "application/pdf", MediaName: "../../test.pdf"}}})
	f.messages = []*p.Message{m, incoming("1", "first", 4000), incoming("", "invalid", 6000), incoming("3", "Your PIN is 123456", 7000)}
	if resp := call(a, "chats", nil); resp.Code != 200 || strings.Contains(resp.Body.String(), "123456") {
		t.Fatal(resp.Body)
	}
	id := a.current.pack("10", "")
	route := "messages?chat=" + id
	resp := call(a, route, nil)
	var got page
	if err := json.Unmarshal(resp.Body.Bytes(), &got); err != nil || len(got.Messages) != 2 || strings.Contains(resp.Body.String(), "private") || strings.Contains(resp.Body.String(), "123456") {
		t.Fatal(resp.Body)
	}
	second := got.Messages[1]
	if got.Chat.ID != id || second.Transport != "RCS" || !second.Mine || second.At != 5 || second.Status != "Delivered" || second.Reactions[0] != "❤️" || got.Messages[0].Text != "first" {
		t.Fatal(resp.Body)
	}
	r := httptest.NewRequest("GET", second.Media[0].URL, nil)
	r.Header.Set("Range", "bytes=1-3")
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 206 || w.Body.String() != "est" || w.Header().Get("Content-Disposition") != "attachment; filename=test.pdf" {
		t.Fatal(w.Code, w.Body, w.Header())
	}
	call(a, route, nil)
	if f.fetched != 1 {
		t.Fatal("cache missed")
	}
	a.Event(f, m)
	call(a, route, nil)
	if f.fetched != 2 || got.Before == "" || call(a, route+"&before="+got.Before, nil).Code != 200 {
		t.Fatal("paging or cache invalidation failed")
	}
	act := command{Chat: id, Message: second.ID, Emoji: "👍"}
	if call(a, "react", act).Code != 200 || call(a, "read", act).Code != 200 || f.reacted != "2👍" || f.read != "10/2" {
		t.Fatal("reaction/read")
	}
	if call(a, "disconnect", struct{}{}).Code != 200 || call(a, route, nil).Code != 503 {
		t.Fatal("disconnect failed")
	}
}
func TestMedia(t *testing.T) {
	a, f := fixture(t)
	for _, kind := range []string{"image/gif", "image/jpeg", "video/mp4", "application/pdf", "audio/mp4", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"} {
		cmd := command{ExpectedRCS: &rcs, ID: uuid.NewString(), Chat: a.current.pack("10", ""), File: &upload{Name: "my file", Mime: kind, Data: []byte("data")}}
		if w := call(a, "send", cmd); w.Code != 200 || f.uploads[len(f.uploads)-1] != kind {
			t.Fatal(kind, w.Body)
		}
		cmd.ID = uuid.NewString()
		cmd.Text = "caption"
		if call(a, "send", cmd).Code != 200 {
			t.Fatal("caption failed")
		}
		parts := f.sent[len(f.sent)-1].MessagePayload.MessageInfo
		if len(parts) != 2 || parts[0].GetMediaContent() == nil || parts[1].GetMessageContent().GetContent() != "caption" {
			t.Fatal("caption missing")
		}
	}
	for _, size := range []int{0, maxFile + 1} {
		if _, e := (upload{Data: make([]byte, size), Mime: "audio/mp4"}).prepare(t.Context(), f); e == nil || !strings.Contains(e.Error, "25 MiB") {
			t.Fatalf("wrong size error for %d bytes: %v", size, e)
		}
	}
}

func TestRCSScreenshot(t *testing.T) {
	a, f := fixture(t)
	const name = "T3_Code_(Nightly)_bZNhTo0Gg7.png"
	cmd := command{ExpectedRCS: &rcs, ID: uuid.NewString(), Chat: a.current.pack("10", ""), Text: "we're trying.",
		File: &upload{Name: name, Mime: "image/png", Data: make([]byte, 60<<10)}}
	if w := call(a, "send", cmd); w.Code != 200 || len(f.sent) != 1 || !f.sent[0].ForceRCS {
		t.Fatal("screenshot send failed", w.Body)
	}
	parts := f.sent[0].MessagePayload.MessageInfo
	if len(parts) != 2 || parts[0].GetMediaContent().GetMediaName() != name || parts[1].GetMessageContent().GetContent() != cmd.Text {
		t.Fatal("missing screenshot or caption")
	}
	m := incoming("2", "", 5000)
	m.MessageInfo = parts
	f.messages = []*p.Message{m}
	if w := call(a, "messages?chat="+cmd.Chat, nil); w.Code != 200 || !strings.Contains(w.Body.String(), name) {
		t.Fatal("screenshot hidden in history", w.Body)
	}
}

func TestPrivateAttachmentNames(t *testing.T) {
	a, f := fixture(t)
	for _, name := range []string{"code_1234.png", "123-456 code.png", "PIN_123456.png", "otp_a3bc.png", "<#>login.png", "@example.com #abcd.png"} {
		file := &upload{Name: name, Mime: "image/png", Data: []byte("image")}
		cmd := command{ExpectedRCS: &rcs, ID: uuid.NewString(), Chat: a.current.pack("10", ""), File: file}
		if w := call(a, "send", cmd); w.Code != 400 || !strings.Contains(w.Body.String(), "verification code") {
			t.Errorf("wrong error for %q: %s", name, w.Body)
		}
		m := incoming("2", "caption", 5000)
		m.MessageInfo = append(m.MessageInfo, &p.MessageInfo{Data: &p.MessageInfo_MediaContent{MediaContent: &p.MediaContent{MediaName: name}}})
		if got, ok := a.current.convert(f.conv, m); !ok || len(got.Media) != 0 {
			t.Errorf("expected only the caption for %q", name)
		}
	}
	if len(f.uploads) != 0 || len(f.sent) != 0 {
		t.Fatal("private file uploaded or sent")
	}
}

func TestVoiceConversion(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed in build stage")
	}
	_, f := fixture(t)
	src, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=0.25", "-c:a", "libopus", "-f", "webm", "pipe:1").Output()
	if err != nil {
		t.Fatal(err)
	}
	out, e := (upload{Name: "Voice message.webm", Mime: "audio/webm;codecs=opus", Data: src}).prepare(t.Context(), f)
	if e != nil || out.GetMimeType() != "audio/mp4" || out.GetSize() < 500 {
		t.Fatal(out, e)
	}
}
func TestOwnerGrant(t *testing.T) {
	a, f := fixture(t)
	original := a.current
	id := original.pack("10", "")
	b, err := New(a.dir, a.lookup)
	if err != nil {
		t.Fatal(err)
	}
	if w := call(b, "messages?chat="+id, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	b.lookup = func() Source { return Source{} }
	if w := call(b, "chats", nil); w.Code != 503 {
		t.Fatal(w.Body)
	}
	b.lookup = func() Source { return Source{"two", f, func() []*p.SIMCard { return nil }} }
	if w := call(b, "chats", nil); w.Code != 503 {
		t.Fatal("switched accounts")
	}
	if w := call(b, "pair", struct{}{}); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := call(b, "messages?chat="+id, nil); w.Code != 409 {
		t.Fatal("old link reused")
	}
	b.Event(f, &events.AccountChange{})
	if w := call(b, "chats", nil); w.Code != 503 {
		t.Fatal("account change ignored")
	}
	call(b, "disconnect", struct{}{})
	if _, err := os.Stat(filepath.Join(b.dir, "access")); !os.IsNotExist(err) {
		t.Fatal("grant retained")
	}
	if call(b, "pair", struct{}{}).Code == 200 {
		t.Fatal("paired with obsolete login")
	}
}
func TestRouteProtection(t *testing.T) {
	a, f := fixture(t)
	cmd := command{ID: uuid.NewString(), Chat: a.current.pack("10", ""), ExpectedRCS: &rcs, Text: "hello"}
	f.conv.SimCard.RCSChats.Enabled = false
	if call(a, "send", cmd).Code != 409 {
		t.Fatal("RCS disabled")
	}
	f.conv.Type = p.ConversationType_SMS
	if call(a, "send", cmd).Code != 409 || len(f.sent) != 0 {
		t.Fatal("unexpected fallback")
	}
	sms := false
	cmd.ExpectedRCS = &sms
	if call(a, "send", cmd).Code != 200 || len(f.sent) != 1 || f.sent[0].ForceRCS {
		t.Fatal("explicit SMS")
	}
}

func TestConversationPaging(t *testing.T) {
	a, _ := fixture(t)
	var first, second chatList
	if json.Unmarshal(call(a, "chats", nil).Body.Bytes(), &first) != nil || first.Before == "" {
		t.Fatal("missing cursor")
	}
	if json.Unmarshal(call(a, "chats?before="+first.Before, nil).Body.Bytes(), &second) != nil || len(second.Chats) != 1 || second.Chats[0].ID != a.current.pack("11", "") || second.Before != "" {
		t.Fatal("bad page")
	}
	if call(a, "messages?chat="+first.Chats[0].ID+"&before="+first.Before, nil).Code != 400 {
		t.Fatal("accepted conversation cursor for message history")
	}
}

func TestUploadRevalidation(t *testing.T) {
	for _, change := range []string{"sim", "transport", "grant"} {
		t.Run(change, func(t *testing.T) {
			a, f := fixture(t)
			f.afterUpload = func() {
				switch change {
				case "sim":
					f.conv.SimCard.SIMData.SIMPayload = &p.SIMPayload{SIMNumber: 2}
				case "transport":
					f.conv.Type = p.ConversationType_SMS
				case "grant":
					call(a, "disconnect", struct{}{})
				}
			}
			w := call(a, "send", command{ID: uuid.NewString(), Chat: a.current.pack("10", ""), ExpectedRCS: &rcs, File: &upload{Name: "test", Mime: "application/pdf", Data: []byte("example")}})
			if w.Code < 400 || len(f.sent) != 0 || len(f.uploads) != 1 {
				t.Fatal("sent after route changed", w.Body)
			}
		})
	}
}

func TestCodeInMessageText(t *testing.T) {
	a, f := fixture(t)
	cmd := command{ExpectedRCS: &rcs, ID: uuid.NewString(), Chat: a.current.pack("10", ""), Text: "from t3 code"}
	if w := call(a, "send", cmd); w.Code != 200 || len(f.sent) != 1 {
		t.Fatal("ordinary message rejected", w.Body)
	}
	m := incoming("2", cmd.Text, 5000)
	m.MessageStatus.Status = p.MessageStatusType_OUTGOING_COMPLETE
	m.TmpID = f.sent[0].TmpID
	if got, ok := a.current.convert(f.conv, m); !ok || got.Text != cmd.Text || got.ClientID != cmd.ID || safe(cmd.Text) != cmd.Text {
		t.Fatal("missing outgoing message or transaction ID")
	}
	for _, text := range []string{"T3 Code: 123456", "123-456 is your code", "code: X7K-9QP", "code A3BC", "code A1-B2-C3", "OTP T3", "login code 1234", "<#> hello", "@example.com #abcd"} {
		cmd.ID, cmd.Text = uuid.NewString(), text
		if w := call(a, "send", cmd); w.Code != 400 || len(f.sent) != 1 || safe(text) != "" {
			t.Errorf("expected private message to be blocked: %q", text)
		}
	}
}

func TestLinkedPreview(t *testing.T) {
	a, f := fixture(t)
	const target = "https://x.com/example/status/12345?s=19"
	const image = "https://pbs.twimg.com/ext_tw_video_thumb/12345/cover.jpg"
	m := incoming("2", target, 5000)
	m.LinkPreview = &p.LinkPreview{URL: target, Title: "Example", Description: "A video", ImageURL: image}
	got, ok := a.current.convert(f.conv, m)
	if !ok || got.Preview == nil || got.Preview.Title != "Example" || !got.Preview.Video ||
		!strings.HasPrefix(got.Preview.Image, "/api/gm/media?id=") || strings.Contains(got.Preview.Image, "twimg") {
		t.Fatalf("invalid linked preview: %+v", got.Preview)
	}
	for _, src := range []string{"https://pbs.twimg.com.example.org/photo", "http://pbs.twimg.com/photo", "https://pbs.twimg.com:1234/", "https://other.example/image", "https://name@pbs.twimg.com/", "file:///photo"} {
		m.LinkPreview.ImageURL = src
		m.LinkPreview.Description = "OTP 2345"
		if card := a.current.linkPreview(m, target); card == nil || card.Image != "" || card.Description != "" {
			t.Fatalf("unsafe preview: %+v", card)
		}
	}
	m.LinkPreview.URL = "https://elsewhere.example"
	if a.current.linkPreview(m, target) != nil {
		t.Fatal("unrelated preview was accepted")
	}
}
