package linked

import (
	"context"
	"crypto/sha256"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	p "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

type linkCard struct {
	URL         string `json:"url"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Image       string `json:"image,omitempty"`
	Video       bool   `json:"video,omitempty"`
}

// Use the phone's existing metadata. Never visit the page in a message or
// let the sender choose an arbitrary host for a background request.
func (l *link) linkPreview(m *p.Message, text string) *linkCard {
	preview := m.GetLinkPreview()
	if preview == nil || preview.URL == "" || len(preview.URL) > 4096 || !strings.Contains(text, preview.URL) {
		return nil
	}
	dest, err := url.Parse(preview.URL)
	if err != nil || dest.User != nil || dest.Hostname() == "" || (dest.Scheme != "https" && dest.Scheme != "http") {
		return nil
	}
	card := &linkCard{URL: preview.URL, Title: safe(preview.Title), Description: safe(preview.Description)}
	if image := preview.ImageURL; trustedThumbnail(image) {
		hash := sha256.Sum256([]byte(l.scope + "\x00preview\x00" + m.MessageID + "\x00" + image))
		id := encoding.EncodeToString(hash[:])
		l.saveRef(id, mediaRef{previewImage: image})
		card.Image = "/api/gm/media?id=" + id
		card.Video = strings.Contains(image, "video_thumb/") ||
			strings.Contains(image, "://i.ytimg.com/vi")
	}
	if card.Title == "" && card.Description == "" && card.Image == "" {
		return nil
	}
	return card
}

func trustedThumbnail(raw string) bool {
	if raw == "" || len(raw) > 4096 {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" {
		return false
	}
	switch u.Host {
	case "pbs.twimg.com", "i.ytimg.com", "img.youtube.com", "i.redd.it", "preview.redd.it", "i.imgur.com",
		"lh3.googleusercontent.com", "encrypted-tbn0.gstatic.com", "encrypted-tbn1.gstatic.com", "encrypted-tbn2.gstatic.com", "encrypted-tbn3.gstatic.com":
		return true
	}
	return false
}

var previewSlots = make(chan struct{}, 4)
var previewHTTP = &http.Client{
	Timeout:       6 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func servePreview(ctx context.Context, w http.ResponseWriter, image string) {
	select {
	case previewSlots <- struct{}{}:
		defer func() { <-previewSlots }()
	case <-ctx.Done():
		return
	}
	missing := fail(404, "Preview unavailable.")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, image, nil)
	if err != nil || !trustedThumbnail(image) {
		write(w, nil, missing)
		return
	}
	res, err := previewHTTP.Do(req)
	if err != nil {
		write(w, nil, missing)
		return
	}
	defer res.Body.Close()
	const limit = 3 << 20
	if res.StatusCode != http.StatusOK || res.ContentLength > limit {
		write(w, nil, missing)
		return
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(data) > limit {
		write(w, nil, missing)
		return
	}
	switch kind := http.DetectContentType(data); kind {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
		w.Header().Set("Content-Type", kind)
		_, _ = w.Write(data)
	default:
		write(w, nil, missing)
	}
}
