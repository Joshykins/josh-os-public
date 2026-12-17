package linked

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/google/uuid"
	p "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

var number = regexp.MustCompile(`^\+?[0-9]{5,15}$`)
var punctuation = strings.NewReplacer(" ", "", "-", "", "(", "", ")", "", ".", "")

func (l *link) start(ctx context.Context, numbers []string) (any, *problem) {
	if len(numbers) == 0 || len(numbers) > 30 {
		return nil, invalid
	}
	req := &p.GetOrCreateConversationRequest{}
	seen := map[string]bool{}
	for _, raw := range numbers {
		n := punctuation.Replace(strings.TrimSpace(raw))
		if !number.MatchString(n) || seen[n] {
			return nil, invalid
		}
		seen[n] = true
		req.Numbers = append(req.Numbers, &p.ContactNumber{MysteriousInt: 2, Number: n, Number2: n})
	}
	out, err := l.phone.GetOrCreateConversation(ctx, req)
	if err == nil && len(numbers) > 1 && out.GetStatus() == p.GetOrCreateConversationResponse_CREATE_RCS {
		name, create := "", true
		req.RCSGroupName = &name
		req.CreateRCSGroup = &create
		out, err = l.phone.GetOrCreateConversation(ctx, req)
	}
	c := out.GetConversation()
	if err != nil || c.GetConversationID() == "" || c.IsGroupChat != (len(numbers) > 1) {
		return nil, fail(502, "Google Messages couldn’t open that chat. Check the numbers on your phone.")
	}
	l.generation.Add(1)
	item := l.summary(c)
	if item.Name == "Conversation" {
		item.Name = strings.Join(numbers, ", ")
	}
	return map[string]chat{"chat": item}, nil
}

// Prefer live SIM settings over a possibly stale conversation snapshot.
// An unknown route must never be treated as consent to carrier fallback.
func (l *link) sim(c *p.Conversation) *p.SIMPayload {
	if c.DefaultOutgoingID == "" || (c.Type != p.ConversationType_RCS && c.Type != p.ConversationType_SMS) {
		return nil
	}
	card := c.SimCard
	if cards := l.sims(); len(cards) > 0 {
		card = nil
		for _, s := range cards {
			if s.GetSIMParticipant().GetID() == c.DefaultOutgoingID {
				card = s
				break
			}
		}
	}
	if card.GetSIMParticipant().GetID() != c.DefaultOutgoingID || isRCS(c) && !card.GetRCSChats().GetEnabled() {
		return nil
	}
	return card.GetSIMData().GetSIMPayload()
}

var accepted = map[string]string{"status": "Accepted by Google Messages"}

// The receipt holds only a keyed fingerprint and outcome. Once a request
// crosses the send boundary, even a crash must not result in a blind retry.
func (a *app) send(ctx context.Context, l *link, c *p.Conversation, cmd command) (any, *problem) {
	id, err := uuid.Parse(cmd.ID)
	if err != nil || id.String() != cmd.ID || id == uuid.Nil || c.DefaultOutgoingID == "" || c.ReadOnly || (cmd.File == nil && strings.TrimSpace(cmd.Text) == "") || len(cmd.Text) > 32000 {
		return nil, invalid
	}
	if cmd.ExpectedRCS == nil || *cmd.ExpectedRCS != isRCS(c) {
		l.generation.Add(1)
		return nil, fail(409, "The messaging service changed. Refresh the chat and review the send method.")
	}
	if sensitive.MatchString(cmd.Text) {
		return nil, fail(400, "Send verification codes directly on your phone.")
	}
	payload := &p.MessagePayload{TmpID: cmd.ID, TmpID2: cmd.ID, ConversationID: c.ConversationID, ParticipantID: c.DefaultOutgoingID}
	req := &p.SendMessageRequest{TmpID: cmd.ID, ConversationID: c.ConversationID, MessagePayload: payload, SIMPayload: l.sim(c), ForceRCS: isRCS(c)}
	if req.SIMPayload == nil {
		return nil, fail(409, "Check the selected SIM and messaging service on your phone.")
	}
	if cmd.ReplyTo != "" {
		target, ok := l.unpack(cmd.ReplyTo, c.ConversationID)
		if !ok || !isRCS(c) {
			return nil, fail(409, "Quoted replies require an RCS chat.")
		}
		req.Reply = &p.ReplyPayload{MessageID: target}
	}
	receipt := "send-" + cmd.ID
	mac := hmac.New(sha256.New, []byte(l.scope))
	_ = json.NewEncoder(mac).Encode(cmd)
	digest := mac.Sum(nil)
	if saved, err := os.ReadFile(filepath.Join(a.dir, receipt)); err == nil {
		if len(saved) == len(digest)+1 && saved[0] == '+' && hmac.Equal(saved[1:], digest) {
			return accepted, nil
		}
		return nil, unknown
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, fail(500, "Couldn’t check the send record.")
	}
	if cmd.File != nil {
		media, e := cmd.File.prepare(ctx, l.phone)
		if e != nil {
			return nil, e
		}
		payload.MessageInfo = []*p.MessageInfo{{Data: &p.MessageInfo_MediaContent{MediaContent: media}}}
		// A large upload can take long enough for the selected SIM or route to change.
		latest, e := l.conversation(ctx, cmd.Chat)
		if e != nil || latest.ReadOnly || latest.DefaultOutgoingID != c.DefaultOutgoingID || isRCS(latest) != *cmd.ExpectedRCS {
			return nil, fail(409, "The chat changed during upload. Review before sending again.")
		}
		current := l.sim(latest)
		if current == nil || current.GetSIMNumber() != req.SIMPayload.GetSIMNumber() {
			return nil, fail(409, "The selected SIM changed during upload. Review before sending again.")
		}
	}
	if strings.TrimSpace(cmd.Text) != "" {
		payload.MessageInfo = append(payload.MessageInfo, &p.MessageInfo{Data: &p.MessageInfo_MessageContent{MessageContent: &p.MessageContent{Content: cmd.Text}}})
	}
	_, live, _ := a.resolve("")
	if live != l || ctx.Err() != nil || l.ctx.Err() != nil {
		return nil, unavailable
	}
	if err := reserve(a.dir, receipt, digest); err != nil {
		if errors.Is(err, os.ErrExist) {
			return nil, unknown
		}
		return nil, fail(500, "Couldn’t save the send record. Nothing sent.")
	}
	out, err := l.phone.SendMessage(ctx, req)
	if err != nil || out == nil {
		return nil, unknown
	}
	if out.Status != p.SendMessageResponse_SUCCESS {
		return nil, fail(502, "Google Messages did not confirm this send. Check your phone.")
	}
	if err := atomicWrite(a.dir, receipt, append([]byte{'+'}, digest...)); err != nil {
		return nil, unknown
	}
	return accepted, nil
}

// Create-only even if an old connection is still winding down. A partial
// receipt is an uncertain outcome and must block a second send.
func reserve(dir, name string, digest []byte) error {
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err = f.Write(append([]byte{'?'}, digest...)); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
