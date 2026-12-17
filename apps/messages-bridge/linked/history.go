package linked

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	p "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

type chat struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Number  string `json:"number,omitempty"`
	Group   bool   `json:"group"`
	RCS     bool   `json:"rcs"`
	Unread  bool   `json:"unread"`
	Preview string `json:"preview"`
	At      int64  `json:"at"`
}
type message struct {
	Preview   *linkCard `json:"preview,omitempty"`
	ID        string    `json:"id"`
	ClientID  string    `json:"clientId,omitempty"`
	Chat      string    `json:"chat"`
	Sender    string    `json:"sender"`
	Mine      bool      `json:"mine"`
	At        int64     `json:"at"`
	Text      string    `json:"text"`
	Status    string    `json:"status"`
	Transport string    `json:"transport,omitempty"`
	Media     []media   `json:"media"`
	Reactions []string  `json:"reactions,omitempty"`
	ReplyTo   string    `json:"replyTo,omitempty"`
}
type chatList struct {
	Chats  []chat `json:"chats"`
	Before string `json:"before,omitempty"`
}
type page struct {
	Chat     chat      `json:"chat"`
	Messages []message `json:"messages"`
	Typing   bool      `json:"typing,omitempty"`
	Before   string    `json:"before,omitempty"`
}
type cacheEntry struct {
	version uint64
	expires time.Time
	value   any
}

// Bind IDs to the paired device and message IDs to their parent chat. A stale
// page from an old pairing must never address a new phone's conversation.
var encoding = base64.RawURLEncoding

func (l *link) pack(id, parent string) string {
	if id == "" {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(l.scope))
	mac.Write([]byte(parent + "\x00" + id))
	return encoding.EncodeToString(mac.Sum(nil)[:16]) + "." + encoding.EncodeToString([]byte(id))
}
func (l *link) unpack(value, parent string) (string, bool) {
	if len(value) > 2048 {
		return "", false
	}
	_, body, ok := strings.Cut(value, ".")
	id, err := encoding.DecodeString(body)
	return string(id), ok && err == nil && len(id) > 0 && hmac.Equal([]byte(l.pack(string(id), parent)), []byte(value))
}

// Deliberately conservative for the linked stream. Unfiltered data never goes
// into the normal inbox, search index, AI hook or app request logs.
const machineCode = `<#>|@[\w.-]+\s+#\w{4,}`
const privateKeywords = `otp|pin\b|passcode|password|verif|one.time|2fa|log ?in|sign ?in|security|authenticat|c[oó]digo|clave|contrase[nñ]a|kennwort|passwort|mot de passe`

func nearNumber(words, number string) string {
	keyword := "(?:" + words + ")"
	const gap = `[\s\S]{0,100}`
	return keyword + gap + number + "|" + number + gap + keyword
}

// "Code" also appears in product names like "T3 Code". Count standalone
// digits, split numbers and mixed tokens, but not a lone digit in a short
// label. Stronger login keywords still match even a single embedded digit.
const codeNumber = `(?:\b\d|\d\w|\w{2}\d|\d.{0,12}\d)`

var sensitive = regexp.MustCompile("(?i)" + machineCode + "|" +
	nearNumber(privateKeywords, `\d`) + "|" + nearNumber("code", codeNumber))

// Screenshot names often combine app names like "Code" with isolated digits.
// Require four digits (including split codes) only for that ambiguous keyword.
var sensitiveFilename = regexp.MustCompile("(?i)" + machineCode + "|" +
	nearNumber("pin_|"+privateKeywords, `\d`) + "|" + nearNumber("code", `\d(?:[\s._-]*\d){3}`))

func safe(s string) string {
	if sensitive.MatchString(s) {
		return ""
	}
	return s
}
func who(person *p.Participant) string {
	return safe(cmp.Or(person.GetFullName(), person.GetFirstName(), person.GetFormattedNumber(), person.GetID().GetNumber()))
}
func isRCS(c *p.Conversation) bool {
	return c.Type == p.ConversationType_RCS && c.SendMode == p.ConversationSendMode_SEND_MODE_AUTO
}
func (l *link) summary(c *p.Conversation) chat {
	name := safe(c.Name)
	var peer *p.Participant
	var ambiguous bool
	var names []string
	for _, person := range c.Participants {
		// Google includes hidden participants that can recur across unrelated
		// chats. Only a single visible peer can identify a Pixel conversation.
		if !person.GetIsVisible() || person.GetIsMe() || (c.DefaultOutgoingID != "" && person.GetID().GetParticipantID() == c.DefaultOutgoingID) {
			continue
		}
		if n := who(person); n != "" {
			names = append(names, n)
		}
		if peer != nil {
			ambiguous = true
		}
		peer = person
	}
	var num string
	if !c.IsGroupChat && !ambiguous && peer != nil {
		num = cmp.Or(peer.GetID().GetNumber(), peer.GetFormattedNumber())
	}
	preview := safe(c.LatestMessage.GetDisplayContent())
	return chat{ID: l.pack(c.ConversationID, ""), Name: cmp.Or(name, strings.Join(names, ", "), num, "Conversation"), Number: num, Group: c.IsGroupChat, RCS: isRCS(c), Unread: c.Unread, Preview: preview, At: c.LastMessageTimestamp / 1000}
}
func (l *link) conversation(ctx context.Context, id string) (*p.Conversation, *problem) {
	remote, ok := l.unpack(id, "")
	if !ok {
		return nil, fail(409, "This chat belongs to another pairing. Reopen it from the chat list.")
	}
	c, err := l.phone.GetConversation(ctx, remote)
	if err != nil || c.GetConversationID() != remote {
		return nil, unavailable
	}
	return c, nil
}

func (l *link) withTyping(r *http.Request, data any) any {
	result, ok := data.(page)
	if !ok || r.URL.Query().Get("before") != "" {
		return data
	}
	id, _ := l.unpack(r.URL.Query().Get("chat"), "")
	until, ok := l.typing.Load(id)
	if ok {
		result.Typing = time.Now().Before(until.(time.Time))
		if !result.Typing {
			l.typing.CompareAndDelete(id, until)
		}
	}
	return result
}

func (l *link) pages(ctx context.Context, r *http.Request) (any, *problem) {
	key := r.URL.RequestURI()
	version := l.generation.Load()
	if item, ok := l.cache[key]; ok && item.version == version && time.Now().Before(item.expires) {
		return l.withTyping(r, item.value), nil
	}
	var data any
	chatID, before := r.URL.Query().Get("chat"), r.URL.Query().Get("before")
	parent := "cursor/" + chatID
	if r.URL.Path == "/api/gm/chats" {
		parent = "inbox"
	}
	var cursor *p.Cursor
	if before != "" {
		raw, ok := l.unpack(before, parent)
		cursor = &p.Cursor{}
		if !ok || json.Unmarshal([]byte(raw), cursor) != nil {
			return nil, invalid
		}
	}
	next := func(c *p.Cursor, count int) string {
		if c == nil || count == 0 {
			return ""
		}
		raw, _ := json.Marshal(c)
		token := l.pack(string(raw), parent)
		if token == before {
			return ""
		}
		return token
	}
	if r.URL.Path == "/api/gm/chats" {
		resp, err := l.phone.ListConversations(ctx, &p.ListConversationsRequest{Count: 100, Folder: p.ListConversationsRequest_INBOX, Cursor: cursor})
		if err != nil || resp == nil {
			return nil, unavailable
		}
		list := make([]chat, 0, len(resp.Conversations))
		for _, c := range resp.Conversations {
			if c.GetConversationID() != "" {
				list = append(list, l.summary(c))
			}
		}
		data = chatList{Chats: list, Before: next(resp.Cursor, len(resp.Conversations))}
	} else {
		c, e := l.conversation(ctx, chatID)
		if e != nil {
			return nil, e
		}
		resp, err := l.phone.FetchMessages(ctx, c.ConversationID, 50, cursor)
		if err != nil || resp == nil {
			return nil, unavailable
		}
		result := page{Chat: l.summary(c), Messages: []message{}}
		for _, msg := range resp.Messages {
			if item, ok := l.convert(c, msg); ok {
				result.Messages = append(result.Messages, item)
			}
		}
		sort.SliceStable(result.Messages, func(i, j int) bool { return result.Messages[i].At < result.Messages[j].At })
		result.Before = next(resp.Cursor, len(resp.Messages))
		data = result
	}
	if len(l.cache) >= 24 {
		clear(l.cache)
	}
	l.cache[key] = cacheEntry{version, time.Now().Add(30 * time.Second), data}
	return l.withTyping(r, data), nil
}

func (l *link) convert(c *p.Conversation, m *p.Message) (message, bool) {
	st := m.GetMessageStatus().GetStatus()
	if m.GetMessageID() == "" || m.ConversationID != c.ConversationID || st >= 200 || st == p.MessageStatusType_INCOMING_DELETED || st == p.MessageStatusType_OUTGOING_DELETED {
		return message{}, false
	}
	out := message{ID: l.pack(m.MessageID, c.ConversationID), Chat: l.pack(c.ConversationID, ""), Sender: who(m.SenderParticipant), Mine: st > 0 && st < 100, At: m.Timestamp / 1000, Media: []media{}, ReplyTo: l.pack(m.ReplyMessage.GetMessageID(), c.ConversationID)}
	for _, person := range c.Participants {
		if person.GetID().GetParticipantID() == m.ParticipantID && m.ParticipantID != "" {
			out.Sender = cmp.Or(out.Sender, who(person))
			if st == 0 {
				out.Mine = person.GetIsMe() || m.ParticipantID == c.DefaultOutgoingID
			}
		}
	}
	switch m.GetType() {
	case 1:
		out.Transport = "SMS"
	case 2, 3:
		out.Transport = "MMS"
	case 4:
		out.Transport = "RCS"
	}
	if out.Mine {
		if len(m.TmpID) == 36 && uuid.Validate(m.TmpID) == nil {
			out.ClientID = m.TmpID
		}
		switch st {
		case p.MessageStatusType_OUTGOING_COMPLETE:
			out.Status = "Sent"
		case p.MessageStatusType_OUTGOING_DELIVERED:
			out.Status = "Delivered"
		case p.MessageStatusType_OUTGOING_DISPLAYED:
			out.Status = "Read"
		case p.MessageStatusType_OUTGOING_SEND_AFTER_PROCESSING, p.MessageStatusType_OUTGOING_YET_TO_SEND, p.MessageStatusType_OUTGOING_SENDING, p.MessageStatusType_OUTGOING_RESENDING:
			out.Status = "Sending"
		case p.MessageStatusType_OUTGOING_DRAFT:
			return message{}, false
		default:
			out.Status = "Check phone"
		}
	}
	for _, part := range m.MessageInfo {
		out.Text += cmp.Or(part.GetMessageContent().GetContent(), part.GetLocationContent().GetMessageContent().GetContent())
	}
	if sensitive.MatchString(out.Text) {
		return message{}, false
	}
	out.Preview = l.linkPreview(m, out.Text)
	for _, part := range m.MessageInfo {
		if file := part.GetMediaContent(); file != nil && !sensitiveFilename.MatchString(file.MediaName) {
			out.Media = append(out.Media, l.remember(m.MessageID, part.GetActionMessageID(), file))
		}
	}
	for _, entry := range m.Reactions {
		if emoji := cmp.Or(entry.GetData().GetUnicode(), entry.GetData().GetType().Unicode()); emoji != "" {
			out.Reactions = append(out.Reactions, emoji)
		}
	}
	if out.Text == "" && len(out.Media) == 0 {
		out.Text = "Open in Google Messages"
	}
	return out, true
}
