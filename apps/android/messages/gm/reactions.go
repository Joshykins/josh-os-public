package gm

import (
	"context"
	"strings"
	"time"

	pb "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

// Unknown participants or multiple reactions by one person are ambiguous.
func reactions(conv *pb.Conversation, msg *pb.Message) *badges {
	out := &badges{CanReact: canSend(conv)}
	self := map[string]bool{conv.DefaultOutgoingID: true}
	var peer string
	for _, p := range conv.Participants {
		id := p.GetID().GetParticipantID()
		if p.IsMe {
			self[id] = true
		} else if p.IsVisible {
			peer = id
		}
	}
	for _, entry := range msg.Reactions {
		data := entry.GetData()
		emoji := data.GetType().Unicode()
		if data.GetType() == pb.EmojiType_CUSTOM {
			emoji = data.GetUnicode()
		}
		if emoji == "" || len(emoji) > 64 {
			return &badges{}
		}
		for _, id := range entry.GetParticipantIDs() {
			switch {
			case id == "":
				return &badges{}
			case self[id] && out.Mine == "":
				out.Mine = emoji
			case id == peer && out.Theirs == "":
				out.Theirs = emoji
			default:
				return &badges{}
			}
		}
	}
	return out
}

func (c *Connection) react(ctx context.Context, client API, r Request, conv *pb.Conversation) Result {
	if !canSend(conv) || !identifier.MatchString(r.Message) || r.Expected == r.Emoji || len(r.Emoji) > 64 || strings.TrimSpace(r.Emoji) != r.Emoji {
		return Result{State: "unsupported"}
	}
	now := time.Now().UnixMilli()
	if r.Expires <= now || r.Expires > now+30000 {
		return Result{State: "changed"}
	}
	c.mu.Lock()
	sim := c.sims[conv.DefaultOutgoingID]
	if len(c.sims) == 0 {
		sim = conv.SimCard
	}
	c.mu.Unlock()
	if sim.GetSIMParticipant().GetID() != conv.DefaultOutgoingID || !sim.GetRCSChats().GetEnabled() || sim.GetSIMData().GetSIMPayload() == nil {
		return Result{State: "unsupported"}
	}
	page, err := client.FetchMessages(ctx, r.Chat, 100, nil)
	if err != nil {
		return Result{State: "failed"}
	}
	for _, msg := range page.GetMessages() {
		if msg.GetMessageID() != r.Message {
			continue
		}
		line, ok := convert(r.Chat, msg)
		if !ok || line.Transport != "RCS" {
			break
		}
		current := reactions(conv, msg)
		if !current.CanReact || current.Mine != r.Expected || time.Now().UnixMilli() >= r.Expires {
			break
		}
		action, emoji := pb.SendReactionRequest_ADD, r.Emoji
		if r.Emoji == "" {
			action, emoji = pb.SendReactionRequest_REMOVE, r.Expected
		} else if r.Expected != "" {
			action = pb.SendReactionRequest_SWITCH
		}
		ack, err := client.SendReaction(ctx, &pb.SendReactionRequest{MessageID: r.Message, Action: action, ReactionData: pb.MakeReactionData(emoji), SIMPayload: sim.GetSIMData().GetSIMPayload()})
		if err != nil || ack == nil {
			return Result{State: "unknown"}
		}
		if !ack.Success {
			return Result{State: "failed"}
		}
		// Acceptance is provisional. Only a later phone read updates the badge.
		return Result{State: "queued"}
	}
	return Result{State: "changed"}
}
