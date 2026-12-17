package linked

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"io"
	"mime"
	"net/http"
	"os/exec"
	"path"
	"strings"
	"time"
	"unicode"

	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	p "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
)

const maxFile = 25 << 20

// Bound concurrent decrypted responses even for albums of large videos.
var mediaSlots = make(chan struct{}, 1)

type upload struct {
	Name string `json:"name"`
	Mime string `json:"mime"`
	Data []byte `json:"data"`
}
type media struct {
	URL  string `json:"url"`
	Name string `json:"name"`
	Mime string `json:"mime"`
	Size int64  `json:"size"`
}
type mediaRef struct {
	previewImage    string
	message, action string
	file            *p.MediaContent
}

func filename(raw string) string {
	name := path.Base(strings.ReplaceAll(raw, "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			return -1
		}
		return r
	}, name)
	if name == "" || name == "." || name == ".." || name == "/" || len(name) > 240 {
		return "attachment"
	}
	return name
}

func (u upload) prepare(ctx context.Context, phone Phone) (*p.MediaContent, *problem) {
	if len(u.Data) == 0 || len(u.Data) > maxFile {
		return nil, fail(400, "Choose a non-empty file up to 25 MiB.")
	}
	if sensitiveFilename.MatchString(u.Name) {
		return nil, fail(400, "The file name looks like it contains a verification code. Check the file and rename it before attaching it again.")
	}
	kind, _, err := mime.ParseMediaType(u.Mime)
	if err != nil || !strings.Contains(kind, "/") || len(kind) > 160 || libgm.MimeToMediaType[strings.SplitN(kind, "/", 2)[0]].Type == 0 {
		return nil, fail(400, "This file type is unsupported.")
	}
	name := filename(u.Name)
	if kind == "audio/webm" || kind == "audio/ogg" && strings.HasPrefix(strings.ToLower(name), "voice") {
		// Chrome records Opus in WebM. The linked client uses AAC in an MP4 container.
		ctxAudio, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		format := "webm"
		if kind == "audio/ogg" {
			format = "ogg"
		}
		cmd := exec.CommandContext(ctxAudio, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "pipe", "-f", format, "-i", "pipe:0", "-vn", "-map", "0:a:0", "-ac", "1", "-ar", "44100", "-c:a", "aac", "-b:a", "96k", "-fs", "26214400", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1")
		cmd.Env = []string{"LC_ALL=C"}
		cmd.Stdin = bytes.NewReader(u.Data)
		converted, err := cmd.Output()
		if err != nil || len(converted) == 0 || len(converted) >= maxFile {
			return nil, fail(400, "Couldn’t convert the recording. Try a shorter audio clip.")
		}
		u.Data = converted
		kind = "audio/mp4"
		name = strings.TrimSuffix(name, path.Ext(name)) + ".m4a"
	}
	out, err := phone.UploadMedia(ctx, u.Data, name, kind)
	if err != nil || out.GetMediaID() == "" {
		return nil, fail(502, "The attachment could not be uploaded. Nothing sent.")
	}
	return out, nil
}

// Only opaque, pairing-specific references leave the process. Never put a
// media decryption key or an external download URL into the browser.
func (l *link) remember(messageID, action string, file *p.MediaContent) media {
	h := sha256.New()
	for _, s := range []string{l.scope, messageID, action, file.MediaID, file.ThumbnailMediaID, file.MediaName} {
		h.Write([]byte(s))
		h.Write([]byte{0})
	}
	h.Write(file.MediaData)
	id := encoding.EncodeToString(h.Sum(nil))
	l.saveRef(id, mediaRef{message: messageID, action: action, file: file})
	kind := cmp.Or(file.MimeType, libgm.FormatToMediaType[file.Format].Format, "application/octet-stream")
	return media{"/api/gm/media?id=" + id, filename(file.MediaName), kind, file.Size}
}

func (l *link) saveRef(id string, ref mediaRef) {
	if l.refs == nil {
		l.refs = make(map[string]mediaRef)
	}
	if _, exists := l.refs[id]; !exists && len(l.refs) >= 512 {
		for key := range l.refs {
			delete(l.refs, key)
			break
		}
	}
	l.refs[id] = ref
}

func (l *link) download(ctx context.Context, w http.ResponseWriter, r *http.Request, ref mediaRef) {
	f := ref.file
	if f.MediaID == "" && ref.action != "" {
		msg, err := l.phone.GetFullSizeImage(ctx, ref.message, ref.action)
		if err == nil && msg.GetMessageID() == ref.message {
			for _, part := range msg.MessageInfo {
				if part.GetActionMessageID() == ref.action && part.GetMediaContent().GetMediaID() != "" {
					f = part.GetMediaContent()
					break
				}
			}
		}
	}
	if f.Size > 100<<20 {
		write(w, nil, fail(413, "Open this large file on your phone."))
		return
	}
	data := f.MediaData
	if f.MediaID != "" || f.ThumbnailMediaID != "" && len(data) == 0 {
		id, key := f.MediaID, f.DecryptionKey
		if id == "" {
			id, key = f.ThumbnailMediaID, f.ThumbnailDecryptionKey
		}
		stream, err := l.phone.DownloadMedia(ctx, id, key)
		if err != nil {
			write(w, nil, unavailable)
			return
		}
		defer stream.Close()
		data, err = io.ReadAll(io.LimitReader(stream, (100<<20)+1))
		if err != nil || len(data) > 100<<20 {
			write(w, nil, unavailable)
			return
		}
	}
	if len(data) == 0 || ctx.Err() != nil {
		write(w, nil, unavailable)
		return
	}
	name := filename(f.MediaName)
	kind, _, _ := mime.ParseMediaType(cmp.Or(f.MimeType, libgm.FormatToMediaType[f.Format].Format))
	disposition := "attachment"
	switch kind {
	case "image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp", "audio/ogg", "audio/webm", "audio/mp4", "audio/aac", "audio/mpeg", "audio/amr", "audio/3gpp", "video/webm", "video/mp4", "video/3gpp":
		disposition = "inline"
	default:
		kind = "application/octet-stream"
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": name}))
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}
