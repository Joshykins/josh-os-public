import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { showToast } from "../../notes/actions";
import { ArrowUpIcon, PlusIcon } from "../../ui/icons";
import { EmojiButton } from "../EmojiPicker";
import { enterSends, useCarrierChange } from "../Compose";
import { problem, request, ValidationError, type Message } from "./api";
import { encode, LIMIT, Review } from "./Media";

interface Props {
  panel: RefObject<HTMLElement | null>;
  ready: boolean;
  rcs: boolean | undefined;
  chat: string;
  name: string;
  reply?: Message;
  setReply: (reply?: Message) => void;
  onSending: (line: Message) => void;
  onSettled: (id: string, status?: string) => void;
}

interface FailedDraft {
  id: string;
  text: string;
  file?: File;
  reply?: Message;
  rcs: boolean;
  error: string;
}

const stopTracks = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

export function Composer({ panel, ready, rcs, chat, name, reply, setReply, onSending, onSettled }: Props) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File>();
  const [tools, setTools] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [restoredRcs, setRestoredRcs] = useState(false);
  const hasDraft = !!text || !!file || !!reply;
  const changedToCarrier = useCarrierChange(!!rcs, hasDraft) || (restoredRcs && !rcs);
  const [encoding, setEncoding] = useState(false);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState<FailedDraft[]>([]);
  const occupied = useRef(false);
  const [voice, setVoice] = useState<"starting" | "recording" | "stopping">();
  const mic = useRef<MediaRecorder | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(false);
  const route = useRef(ready ? rcs : null);
  useLayoutEffect(() => {
    occupied.current = hasDraft || !!voice;
    if (!hasDraft) setRestoredRcs(false);
    route.current = ready ? rcs : null;
    setConfirm(false);
  }, [ready, rcs, text, file, reply, hasDraft, voice]);
  const canAttach = !encoding && !file && !voice;

  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (mic.current) {
        mic.current.onstop = null;
        if (mic.current.state !== "inactive") mic.current.stop();
        stopTracks(mic.current.stream);
      }
    };
  }, []);

  useLayoutEffect(() => {
    const input = box.current;
    if (!input) return;
    input.style.height = "0px";
    input.style.height = `${input.scrollHeight}px`;
  }, [text, file, voice]);
  useEffect(() => {
    if (reply) box.current?.focus({ preventScroll: true });
  }, [reply]);

  function attach(files: FileList) {
    if (!canAttach) return setError("Remove the current attachment before adding another.");
    const pick = files[0];
    if (files.length !== 1 || !pick) return setError("Choose one file at a time.");
    if (pick.size > LIMIT || !pick.size) return setError("Choose a non-empty file up to 25 MiB.");
    setError("");
    setFile(pick);
    setTools(false);
  }

  const drop = useEffectEvent(attach);
  useEffect(() => {
    const node = panel.current!;
    function drag(event: DragEvent) {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (event.type === "drop") drop(event.dataTransfer.files);
      node.classList.toggle("gm-drag", event.type === "dragover");
    }
    const clear = () => node.classList.remove("gm-drag");
    node.addEventListener("dragover", drag);
    node.addEventListener("dragleave", clear);
    node.addEventListener("drop", drag);
    return () => {
      node.removeEventListener("dragover", drag);
      node.removeEventListener("dragleave", clear);
      node.removeEventListener("drop", drag);
    };
  }, [panel]);

  async function record() {
    if (!canAttach) return;
    setError("");
    setTools(false);
    setVoice("starting");
    let stream: MediaStream | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error("Audio recording isn’t supported here.");
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current) return stopTracks(stream);
      const recorder = new MediaRecorder(stream);
      mic.current = recorder;
      const parts: Blob[] = [];
      let bytes = 0;
      let failed = false;
      recorder.ondataavailable = ({ data }) => {
        bytes += data.size;
        if (bytes <= LIMIT) parts.push(data);
        else if (recorder.state !== "inactive") recorder.stop();
      };
      recorder.onerror = () => {
        failed = true;
        stopTracks(recorder.stream);
      };
      recorder.onstop = () => {
        stopTracks(recorder.stream);
        mic.current = null;
        setVoice(undefined);
        if (failed || !bytes) return setError("Couldn’t capture audio. Try recording again.");
        if (bytes > LIMIT) return setError("Recording exceeded 25 MiB. Try a shorter message.");
        const type = recorder.mimeType || parts[0]?.type || "audio/webm";
        const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
        setFile(new File(parts, `voice-message.${ext}`, { type }));
      };
      recorder.start(1000);
      setVoice("recording");
    } catch (e) {
      if (stream) stopTracks(stream);
      mic.current = null;
      setVoice(undefined);
      setError(problem(e));
    }
  }

  function restore(draft: FailedDraft) {
    occupied.current = true;
    setText(draft.text);
    setFile(draft.file);
    setReply(draft.reply);
    setRestoredRcs(draft.rcs);
    setError(draft.error);
    box.current?.focus({ preventScroll: true });
  }

  async function send(approvedCarrier = false) {
    if (!ready || rcs === undefined || encoding || voice || (!file && !text.trim())) return;
    if (changedToCarrier && !approvedCarrier) return setConfirm(true);
    setConfirm(false);
    const id = crypto.randomUUID();
    // Don't let a following text overtake a file still being read.
    if (file) setEncoding(true);
    occupied.current = false;
    setTools(false);
    setText("");
    setFile(undefined);
    setReply(undefined);
    box.current?.focus({ preventScroll: true });
    onSending({
      id, chat, mine: true, at: Date.now(), text: text.trim(), replyTo: reply?.id, media: [],
      sender: "You", status: "Sending…", local: { file },
    });
    setError("");
    let submitted = false;
    try {
      const attachment = file && { name: file.name, mime: file.type || "application/octet-stream", data: await encode(file) };
      if (file) setEncoding(false);
      if (!alive.current) {
        showToast("Attachment cancelled before upload.");
        return;
      }
      if (route.current !== rcs) throw new Error("Connection changed. Review your draft before sending.");
      submitted = true;
      const response = await request<{ status: string }>("send", {
        id, chat, expectedRcs: rcs, text: text.trim(), replyTo: reply?.id, file: attachment,
      });
      if (!alive.current) return;
      if (!response?.status) throw new Error("Send unconfirmed.");
      onSettled(id, response.status);
    } catch (e) {
      const uncertain = submitted && !(e instanceof ValidationError);
      const detail = problem(e);
      const message = uncertain && !detail.includes("before sending again") ?
        `${detail} Check the conversation before sending again.` : detail;
      if (!alive.current) {
        showToast(uncertain ? "Send unconfirmed. Check Google Messages before sending again." : "Message didn’t send.");
        return;
      }
      onSettled(id);
      // A slow request must never replace the next draft.
      const rejected = { id, text, file, reply, rcs, error: message };
      if (occupied.current) setFailed(current => [...current, rejected]);
      else restore(rejected);
    } finally {
      if (file && !submitted) setEncoding(false);
    }
  }

  return (
    <footer className="ib-convo-foot">
      {reply && (
        <div className="gm-review">
          <p className="gm-quote">Replying to {reply.mine ? "yourself" : reply.sender || name} · {reply.text || reply.media?.[0]?.name || "Attachment"}</p>
          <button className="ib-quiet" onClick={() => setReply(undefined)}>Cancel reply</button>
        </div>
      )}
      {file && (
        <div className="gm-review">
          <Review file={file} />
          <button className="ib-quiet" onClick={() => { setFile(undefined); setError(""); }}>Remove</button>
        </div>
      )}
      {tools && (
        <div className="gm-tools">
          {["Photos, videos & GIFs", "File"].map((label, index) => (
            <label key={label} className="ib-quiet gm-picker">{label}
              <input type="file" accept={index === 0 ? "image/*,video/*,.gif" : undefined}
                onChange={(e) => {
                  if (e.target.files?.length) attach(e.target.files);
                  e.target.value = "";
                }} />
            </label>
          ))}
          <button className="ib-quiet" onClick={record}>Record audio</button>
          <p className="gm-note">One file up to 25 MiB.</p>
        </div>
      )}
      {error && <p role="alert" className="gm-error">{error}</p>}
      {failed.map(draft => (
        <div key={draft.id}>
          <p role="alert" className="gm-error">{draft.error}</p>
          <div className="gm-review">
            <p className="gm-quote">{draft.text || draft.file?.name}</p>
            <button className="ib-quiet" disabled={hasDraft || !!voice} onClick={() => {
              restore(draft);
              setFailed(current => current.filter(item => item !== draft));
            }}>Restore draft</button>
            <button className="ib-quiet" onClick={() => setFailed(current => current.filter(item => item !== draft))}>Dismiss</button>
          </div>
        </div>
      ))}
      {rcs === false && !confirm && <p className="gm-note">SMS/MMS · Carrier charges may apply.</p>}
      {confirm && ready && !rcs && (
        <div className="ib-preview ib-confirm-send" role="group" aria-label="Confirm carrier message">
          <span>Send to {name} by SMS/MMS? Carrier charges may apply.</span>
          <button type="button" className="ib-quiet" onClick={() => setConfirm(false)}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => send(true)}>Send SMS/MMS</button>
        </div>
      )}
      {voice ? (
        <div className="gm-tools" role="status">
          <span>{voice === "recording" ? "Recording…" : voice === "starting" ? "Waiting for microphone…" : "Preparing audio…"}</span>
          {voice === "recording" && <button className="ib-quiet" onClick={() => {
            setVoice("stopping");
            mic.current?.stop();
          }}>Stop &amp; review</button>}
        </div>
      ) : (
        <div className="ib-compose">
          {!file && <button className="gm-add" disabled={!canAttach} aria-label="Add attachment" aria-expanded={tools} onClick={() => setTools(!tools)}>
            <PlusIcon size={20} />
          </button>}
          <textarea ref={box} rows={1} className="tk-text" value={text}
            aria-label={`Message ${name}`} placeholder={file ? "Add a caption" : rcs === undefined ? "Message" : rcs ? "RCS message" : "SMS message"} autoComplete="off"
            onChange={(e) => { setText(e.target.value); setTools(false); setError(""); }}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                attach(e.clipboardData.files);
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") setConfirm(false);
              if (event.key === "Enter" && !event.shiftKey && (enterSends() || event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void send();
              }
            }} />
          <EmojiButton disabled={false} onPick={(emoji) => {
            const input = box.current!;
            input.setRangeText(emoji, input.selectionStart, input.selectionEnd, "end");
            setText(input.value);
            input.focus({ preventScroll: true });
          }} />
          <button className="btn btn-primary ib-send" disabled={!ready || encoding || (!file && !text.trim())} onClick={() => send()}>
            <ArrowUpIcon size={16} />Send
          </button>
        </div>
      )}
    </footer>
  );
}
