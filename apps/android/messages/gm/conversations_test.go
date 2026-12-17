package gm

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	pb "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

const recipient = "+12025550123"

type fake struct {
	API
	conv     *pb.Conversation
	send     func(*pb.SendMessageRequest) (*pb.SendMessageResponse, error)
	cursor   *pb.Cursor
	messages []*pb.Message
}

func (f *fake) GetConversation(context.Context, string) (*pb.Conversation, error) { return f.conv, nil }
func (f *fake) SendMessage(_ context.Context, r *pb.SendMessageRequest) (*pb.SendMessageResponse, error) {
	return f.send(r)
}
func (f *fake) UploadMedia(context.Context, []byte, string, string) (*pb.MediaContent, error) {
	return &pb.MediaContent{MediaID: "upload"}, nil
}
func (f *fake) FetchMessages(_ context.Context, _ string, _ int64, cursor *pb.Cursor) (*pb.ListMessagesResponse, error) {
	f.cursor = cursor
	return &pb.ListMessagesResponse{Messages: f.messages}, nil
}
func conversation() *pb.Conversation {
	return &pb.Conversation{ConversationID: "17", DefaultOutgoingID: "11", Type: pb.ConversationType_RCS, Status: pb.ConversationStatus_ACTIVE,
		SimCard:      &pb.SIMCard{SIMParticipant: &pb.SIMParticipant{ID: "11"}, RCSChats: &pb.RCSChats{Enabled: true}, SIMData: &pb.SIMData{SIMPayload: &pb.SIMPayload{SIMNumber: 1}}},
		Participants: []*pb.Participant{{IsMe: true, IsVisible: true}, {IsVisible: true, ID: &pb.SmallInfo{Number: recipient, ParticipantID: "4"}}}, OtherParticipants: []string{"4"}}
}
func message(tx string) *pb.Message {
	return &pb.Message{ConversationID: "17", MessageID: "80", Timestamp: 1800000000123000, TmpID: tx, Type: 4,
		MessageStatus: &pb.MessageStatus{Status: pb.MessageStatusType_OUTGOING_COMPLETE},
		MessageInfo:   []*pb.MessageInfo{{Data: &pb.MessageInfo_MessageContent{MessageContent: &pb.MessageContent{Content: "hi 🌱"}}}}}
}
func TestGuardedSend(t *testing.T) {
	for _, change := range []func(*pb.Conversation){
		func(c *pb.Conversation) { c.SimCard = nil },
		func(c *pb.Conversation) { c.SimCard.RCSChats.Enabled = false },
		func(c *pb.Conversation) { c.SimCard.SIMParticipant.ID = "12" },
		func(c *pb.Conversation) { c.SimCard.SIMData = nil },
		func(c *pb.Conversation) { c.IsGroupChat = true },
		func(c *pb.Conversation) { c.ReadOnly = true },
		func(c *pb.Conversation) { c.ConversationID = "18" },
		func(c *pb.Conversation) { c.Participants[1].ID.Number = "+12025550124" },
		func(c *pb.Conversation) { c.OtherParticipants = []string{"4", "5"} },
		func(c *pb.Conversation) { c.Type = pb.ConversationType_SMS },
		func(c *pb.Conversation) { c.SendMode = pb.ConversationSendMode_SEND_MODE_XMS },
		func(c *pb.Conversation) { c.Status = pb.ConversationStatus_BLOCKED_FOLDER },
		func(c *pb.Conversation) { c.DefaultOutgoingID = "" },
	} {
		f := &fake{conv: conversation()}
		change(f.conv)
		r := Request{Op: "send", Number: recipient, Chat: "17", Transaction: uuid.NewString(), Text: "test"}
		res := new(Connection).Execute(t.Context(), f, r)
		if res.State != "changed" && res.State != "unsupported" {
			t.Fatalf("allowed %+v", f.conv)
		}
	}
}
func TestSendConfirmation(t *testing.T) {
	for _, mode := range []string{"success", "SMS", "timeout", "rejected", "other", "pending"} {
		t.Run(mode, func(t *testing.T) {
			c := &Connection{dirty: map[string]bool{}}
			r := Request{Op: "send", Number: recipient, Chat: "17", Transaction: uuid.NewString(), Text: "hi 🌱", JPEG: []byte("jpeg")}
			calls := 0
			f := &fake{conv: conversation(), send: func(s *pb.SendMessageRequest) (*pb.SendMessageResponse, error) {
				calls++
				p := s.MessagePayload
				if !s.ForceRCS || s.GetSIMPayload().GetSIMNumber() != 1 || s.ConversationID != "17" || p.ConversationID != "17" || p.ParticipantID != "11" ||
					p.TmpID != r.Transaction || p.TmpID2 != p.TmpID || s.TmpID != p.TmpID ||
					p.MessageInfo[0].GetMediaContent().MediaID != "upload" || p.MessageInfo[1].GetMessageContent().Content != r.Text {
					t.Fatal("wrong payload")
				}
				echo := message(r.Transaction)
				switch mode {
				case "timeout":
					return nil, errors.New("timeout")
				case "rejected":
					return &pb.SendMessageResponse{Status: pb.SendMessageResponse_FAILURE_2}, nil
				case "SMS":
					echo.Type = 1
				case "other":
					echo.ConversationID = "99"
				case "pending":
					echo.MessageStatus.Status = pb.MessageStatusType_OUTGOING_SENDING
					if confirmed(echo, r) {
						t.Fatal("premature confirmation")
					}
					return nil, errors.New("no confirmation")
				}
				c.Event(&libgm.WrappedMessage{Message: echo})
				return &pb.SendMessageResponse{Status: pb.SendMessageResponse_SUCCESS}, nil
			}}
			res := c.Execute(t.Context(), f, r)
			want := "unknown"
			if mode == "success" {
				want = "sent"
			}
			if mode == "rejected" {
				want = "rejected"
			}
			if calls != 1 || res.State != want {
				t.Fatalf("calls=%d state=%s", calls, res.State)
			}
		})
	}
}
func TestHistory(t *testing.T) {
	m := message("")
	incoming := message("")
	incoming.MessageStatus.Status = pb.MessageStatusType_INCOMING_COMPLETE
	incoming.MessageID = "81"
	incoming.Type = 1
	draft := message("")
	draft.MessageStatus.Status = pb.MessageStatusType_OUTGOING_DRAFT
	wrong := message("")
	wrong.ConversationID = "18"
	f := &fake{conv: conversation(), messages: []*pb.Message{m, incoming, draft, wrong}}
	res := new(Connection).Execute(t.Context(), f, Request{Op: "page", Chat: "17", Number: recipient, Anchor: "82", Before: 1800000000200})
	if f.cursor.GetLastItemID() != "82" || len(res.Rows) != 2 || res.Rows[0].At != 1800000000123 || !res.Rows[0].Out || res.Rows[0].Transport != "RCS" || res.Rows[1].Out || res.Rows[1].Transport != "SMS" {
		t.Fatal(res)
	}
}

func TestTiedPage(t *testing.T) {
	first, second := message(""), message("")
	second.MessageID = "100"
	f := &fake{conv: conversation(), messages: []*pb.Message{first, second}}
	res := new(Connection).Execute(t.Context(), f, Request{Op: "page", Chat: "17", Number: recipient, Anchor: "100", Before: first.Timestamp / 1000})
	if len(res.Rows) != 1 || res.Rows[0].ID != "80" {
		t.Fatal(res)
	}
}

func TestReceiptsAndTyping(t *testing.T) {
	m := message("")
	for _, test := range []struct {
		kind   int64
		status pb.MessageStatusType
		want   string
	}{
		{4, pb.MessageStatusType_OUTGOING_DELIVERED, "Delivered"},
		{4, pb.MessageStatusType_OUTGOING_DISPLAYED, "Read"},
		{4, pb.MessageStatusType_INCOMING_DISPLAYED, ""},
		{1, pb.MessageStatusType_OUTGOING_DISPLAYED, ""},
	} {
		m.Type, m.MessageStatus.Status = test.kind, test.status
		if line, ok := convert("17", m); !ok || line.Receipt != test.want {
			t.Fatalf("incorrect receipt %+v", line)
		}
	}
	c := &Connection{}
	e := &pb.TypingData{ConversationID: "17", User: &pb.User{Number: recipient}, Type: pb.TypingTypes_STARTED_TYPING}
	c.Event(e)
	if c.typers(time.Now())["17"] != recipient {
		t.Fatal("missing typing")
	}
	if len(c.typers(time.Now().Add(time.Minute))) != 0 {
		t.Fatal("stale indicator")
	}
	c.Event(e)
	e.Type = pb.TypingTypes_STOPPED_TYPING
	c.Event(e)
	if len(c.typers(time.Now())) != 0 {
		t.Fatal("missed stop")
	}
}

type reactionFake struct {
	*fake
	calls int
}

func (f *reactionFake) SendReaction(_ context.Context, req *pb.SendReactionRequest) (*pb.SendReactionResponse, error) {
	f.calls++
	if req.Action != pb.SendReactionRequest_SWITCH || req.MessageID != "80" || req.GetReactionData().GetUnicode() != "😂" {
		panic("wrong reaction")
	}
	return &pb.SendReactionResponse{Success: true}, nil
}
func TestReactionChanges(t *testing.T) {
	m := message("")
	m.Reactions = []*pb.ReactionEntry{{Data: pb.MakeReactionData("👍"), ParticipantIDs: []string{"11", "4"}}}
	f := &reactionFake{fake: &fake{conv: conversation(), messages: []*pb.Message{m}}}
	if current := reactions(f.conv, m); current.Mine != "👍" || current.Theirs != "👍" || !current.CanReact {
		t.Fatal(current)
	}
	c := New()
	r := Request{Op: "react", Chat: "17", Number: recipient, Message: "80", Expected: "👍", Emoji: "😂", Expires: time.Now().Add(10 * time.Second).UnixMilli()}
	if c.Execute(t.Context(), f, r).State != "queued" {
		t.Fatal("matching reaction rejected")
	}
	for _, change := range []func(*Request){func(q *Request) { q.Message = "1" }, func(q *Request) { q.Expected = "" }, func(q *Request) { q.Expires = 0 }, func(q *Request) { q.Number = "+12025550124" }} {
		q := r
		change(&q)
		if c.Execute(t.Context(), f, q).State == "queued" {
			t.Fatal("stale reaction")
		}
	}
	m.Type = 1
	if c.Execute(t.Context(), f, r).State == "queued" || f.calls != 1 {
		t.Fatal("reaction on SMS")
	}
}
