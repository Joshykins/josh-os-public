package gm

import (
	"context"
	"regexp"
	"time"

	"github.com/google/uuid"
	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	pb "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

type chat struct {
	ID     string `json:"id"`
	Number string `json:"number"`
}
type badges struct {
	Mine     string `json:"mine,omitempty"`
	Theirs   string `json:"theirs,omitempty"`
	CanReact bool   `json:"canReact"`
}
type row struct {
	Badges      *badges `json:"badges,omitempty"`
	ID          string  `json:"id"`
	At          int64   `json:"at"`
	Out         bool    `json:"out"`
	Subject     string  `json:"subject,omitempty"`
	Parts       []part  `json:"parts"`
	Transaction string  `json:"transaction,omitempty"`
	Receipt     string  `json:"receipt,omitempty"`
	Transport   string  `json:"transport"`
}
type part struct {
	Type    string `json:"type"`
	Text    string `json:"text,omitempty"`
	MediaID string `json:"mediaID,omitempty"`
	Key     []byte `json:"key,omitempty"`
}

var number = regexp.MustCompile(`^\+[1-9][0-9]{5,14}$`)
var identifier = regexp.MustCompile(`^[0-9]{1,32}$`)

func direct(c *pb.Conversation) string {
	if c == nil || c.IsGroupChat || !identifier.MatchString(c.ConversationID) || len(c.OtherParticipants) > 1 {
		return ""
	}
	switch c.Status {
	case pb.ConversationStatus_ACTIVE, pb.ConversationStatus_ARCHIVED, pb.ConversationStatus_KEEP_ARCHIVED:
	default:
		return ""
	}
	var other string
	for _, p := range c.Participants {
		if p.IsMe || !p.IsVisible {
			continue
		}
		if other != "" || !number.MatchString(p.GetID().GetNumber()) {
			return ""
		}
		if len(c.OtherParticipants) == 1 && c.OtherParticipants[0] != p.GetID().GetParticipantID() {
			return ""
		}
		other = p.GetID().GetNumber()
	}
	return other
}
func canSend(c *pb.Conversation) bool {
	return c != nil && !c.ReadOnly && c.Type == pb.ConversationType_RCS && c.SendMode == pb.ConversationSendMode_SEND_MODE_AUTO && c.DefaultOutgoingID != ""
}
func outgoing(m *pb.Message) bool {
	switch m.GetMessageStatus().GetStatus() {
	case pb.MessageStatusType_OUTGOING_COMPLETE, pb.MessageStatusType_OUTGOING_DELIVERED, pb.MessageStatusType_OUTGOING_DISPLAYED:
		return true
	}
	return false
}
func convert(id string, m *pb.Message) (row, bool) {
	if m.GetConversationID() != id || !identifier.MatchString(m.GetMessageID()) || m.Timestamp <= 0 {
		return row{}, false
	}
	line := row{ID: m.MessageID, At: m.Timestamp / 1000, Subject: m.GetSubject(), Out: outgoing(m)}
	if line.Out {
		line.Transaction = m.TmpID
	} else {
		switch m.GetMessageStatus().GetStatus() {
		case pb.MessageStatusType_INCOMING_COMPLETE, pb.MessageStatusType_INCOMING_DELIVERED, pb.MessageStatusType_INCOMING_DISPLAYED:
		default:
			return row{}, false
		}
	}
	switch m.Type {
	case 1:
		line.Transport = "SMS"
	case 2, 3:
		line.Transport = "MMS"
	case 4:
		line.Transport = "RCS"
		switch m.GetMessageStatus().GetStatus() {
		case pb.MessageStatusType_OUTGOING_DELIVERED:
			line.Receipt = "Delivered"
		case pb.MessageStatusType_OUTGOING_DISPLAYED:
			line.Receipt = "Read"
		}
	default:
		return row{}, false
	}
	for _, p := range m.MessageInfo {
		if body := p.GetMessageContent(); body != nil {
			line.Parts = append(line.Parts, part{Type: "text/plain", Text: body.Content})
		} else if media := p.GetMediaContent(); media != nil {
			mime := libgm.FormatToMediaType[media.Format].Format
			if mime == "" {
				mime = media.MimeType
			}
			line.Parts = append(line.Parts, part{Type: mime, MediaID: media.MediaID, Key: media.DecryptionKey})
		}
	}
	return line, len(line.Parts) > 0
}

type API interface {
	SendReaction(context.Context, *pb.SendReactionRequest) (*pb.SendReactionResponse, error)
	ListConversations(context.Context, *pb.ListConversationsRequest) (*pb.ListConversationsResponse, error)
	GetConversation(context.Context, string) (*pb.Conversation, error)
	FetchMessages(context.Context, string, int64, *pb.Cursor) (*pb.ListMessagesResponse, error)
	SendMessage(context.Context, *pb.SendMessageRequest) (*pb.SendMessageResponse, error)
	UploadMedia(context.Context, []byte, string, string) (*pb.MediaContent, error)
}

func (c *Connection) Execute(ctx context.Context, client API, r Request) Result {
	res := Result{State: "ready"}
	if r.Op == "list" {
		req := &pb.ListConversationsRequest{Count: 50, Folder: pb.ListConversationsRequest_INBOX}
		for range 8 {
			page, err := client.ListConversations(ctx, req)
			if err != nil {
				return Failed(err)
			}
			for _, conv := range page.Conversations {
				if n := direct(conv); n != "" && canSend(conv) {
					res.Chats = append(res.Chats, chat{conv.ConversationID, n})
				}
			}
			if page.Cursor == nil || len(page.Conversations) == 0 {
				break
			}
			req.Cursor = page.Cursor
		}
		return res
	}
	if !number.MatchString(r.Number) || !identifier.MatchString(r.Chat) {
		return Result{State: "invalid"}
	}
	conv, err := client.GetConversation(ctx, r.Chat)
	if err != nil {
		return Failed(err)
	}
	if direct(conv) != r.Number || conv.ConversationID != r.Chat {
		return Result{State: "changed"}
	}
	res.RCS = canSend(conv)
	if r.Op == "react" {
		return c.react(ctx, client, r, conv)
	}
	if r.Op == "send" {
		return c.send(ctx, client, r, conv)
	}
	var cursor *pb.Cursor
	if r.Anchor != "" && r.Before > 0 {
		cursor = &pb.Cursor{LastItemID: r.Anchor, LastItemTimestamp: r.Before}
	}
	page, err := client.FetchMessages(ctx, r.Chat, 100, cursor)
	if err != nil {
		return Failed(err)
	}
	res.More = page.Cursor != nil || len(page.Messages) >= 100
	for _, msg := range page.Messages {
		line, ok := convert(r.Chat, msg)
		earlierID := len(line.ID) < len(r.Anchor) || (len(line.ID) == len(r.Anchor) && line.ID < r.Anchor)
		if ok && (r.Before == 0 || line.At < r.Before || (line.At == r.Before && earlierID)) {
			if line.Transport == "RCS" {
				line.Badges = reactions(conv, msg)
			}
			res.Rows = append(res.Rows, line)
		}
	}
	return res
}

// A successful RPC means accepted. Only a completed RCS echo with the
// correct transaction and conversation can settle the approved command.
func (c *Connection) send(ctx context.Context, client API, r Request, conv *pb.Conversation) Result {
	if !canSend(conv) || (r.Text == "" && len(r.JPEG) == 0) || len(r.JPEG) > 280000 || uuid.Validate(r.Transaction) != nil {
		return Result{State: "unsupported"}
	}
	c.mu.Lock()
	sim := c.sims[conv.DefaultOutgoingID]
	if sim == nil && len(c.sims) == 0 {
		sim = conv.SimCard
	}
	c.pending = r.Transaction
	c.echo = make(chan *pb.Message, 4)
	c.mu.Unlock()
	defer func() { c.mu.Lock(); c.pending = ""; c.echo = nil; c.mu.Unlock() }()
	if sim.GetSIMParticipant().GetID() != conv.DefaultOutgoingID || !sim.GetRCSChats().GetEnabled() || sim.GetSIMData().GetSIMPayload() == nil {
		return Result{State: "unsupported"}
	}
	payload := &pb.MessagePayload{ConversationID: r.Chat, ParticipantID: conv.DefaultOutgoingID, TmpID: r.Transaction, TmpID2: r.Transaction}
	if len(r.JPEG) > 0 {
		media, err := client.UploadMedia(ctx, r.JPEG, "picture.jpg", "image/jpeg")
		if err != nil || media == nil {
			return Result{State: "upload"}
		}
		payload.MessageInfo = append(payload.MessageInfo, &pb.MessageInfo{Data: &pb.MessageInfo_MediaContent{MediaContent: media}})
	}
	if r.Text != "" {
		payload.MessageInfo = append(payload.MessageInfo, &pb.MessageInfo{Data: &pb.MessageInfo_MessageContent{MessageContent: &pb.MessageContent{Content: r.Text}}})
	}
	ack, err := client.SendMessage(ctx, &pb.SendMessageRequest{ConversationID: r.Chat, SIMPayload: sim.GetSIMData().GetSIMPayload(), ForceRCS: true, TmpID: r.Transaction, MessagePayload: payload})
	if err != nil {
		return Result{State: "unknown"}
	}
	if ack == nil {
		return Result{State: "unknown"}
	}
	if ack.GetStatus() != pb.SendMessageResponse_SUCCESS {
		return Result{State: "rejected"}
	}
	timer := time.NewTimer(7 * time.Second)
	defer timer.Stop()
	select {
	case m := <-c.echo:
		if confirmed(m, r) {
			return Result{State: "sent", ID: m.MessageID}
		}
	case <-timer.C:
	case <-ctx.Done():
		return Result{State: "unknown"}
	}
	page, err := client.FetchMessages(ctx, r.Chat, 20, nil)
	if err == nil {
		for _, m := range page.GetMessages() {
			if confirmed(m, r) {
				return Result{State: "sent", ID: m.MessageID}
			}
		}
	}
	return Result{State: "unknown"}
}
func confirmed(m *pb.Message, r Request) bool {
	return m.GetConversationID() == r.Chat && m.GetTmpID() == r.Transaction && m.GetType() == 4 && outgoing(m) && identifier.MatchString(m.GetMessageID())
}
