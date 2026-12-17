import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { reward } from "../ui/feedback";
import { pictureUrl, preparePicture, uploadPicture } from "./pictures";
import { ArrowUpIcon } from "../ui/icons";
import { EmojiButton } from "./EmojiPicker";

interface Props {
  /** What the box starts with: the AI's draft, or a reply that did not go out. */
  initial?: string;
  placeholder: string;
  label: string;
  /** The word on the button. */
  send?: string;
  /** Take the caret as soon as it appears. */
  focus?: boolean;
  /** Phone conversations support pictures over MMS or RCS. */
  pictures?: boolean;
  /** A null route means SMS/MMS, or an app-selected route for notification replies. */
  rcs?: string | null;
  initialImage?: string | null;
  onSend(words: string, image?: string): boolean;
}

/** A keyboard and a pointer: Enter sends. A finger on glass: Enter is a new line, the button sends. */
export const enterSends = (): boolean => typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;

/** A draft started on RCS must never silently switch to a carrier send. */
export function useCarrierChange(rcs: boolean, hasDraft: boolean) {
  const [startedOnRcs, setStartedOnRcs] = useState(false);
  useLayoutEffect(() => {
    if (!hasDraft || rcs) setStartedOnRcs(hasDraft && rcs);
  }, [hasDraft, rcs]);
  return startedOnRcs && !rcs;
}

/**
 * The box a reply is written in, with its one Send. It grows with the
 * words. A draft that changes underneath shows up, unless you have
 * started typing your own.
 */
export function Compose({ initial = "", placeholder, label, send = "Send", focus = false, pictures = false, rcs, initialImage, onSend }: Props) {
  const [words, setWords] = useState(initial);
  const [picture, setPicture] = useState<{ url: string; blob?: Blob; id?: string } | null>(
    initialImage ? { url: pictureUrl(initialImage), id: initialImage } : null,
  );
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const carrier = rcs === null ? (!pictures ? "Messages" : picture ? "MMS" : "SMS") : null;
  const changedToCarrier = useCarrierChange(!!rcs, !!words || !!picture);
  const review = carrier && (!pictures || changedToCarrier);
  const currentRoute = useRef(rcs);
  useLayoutEffect(() => {
    currentRoute.current = rcs;
    setConfirm(false);
  }, [rcs, words, picture]);
  const picker = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  useEffect(() => () => upload.current?.abort(), []);
  useEffect(() => () => {
    if (picture?.blob) URL.revokeObjectURL(picture.url);
  }, [picture]);

  async function attach(files: FileList) {
    if (busy || !files.length) return;
    if (files.length !== 1) return setError("Attach one picture at a time.");
    setBusy("Preparing…");
    setError("");
    try {
      const blob = await preparePicture(files[0]!);
      if (box.current) setPicture({ blob, url: URL.createObjectURL(blob) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t read this picture.");
    } finally {
      setBusy("");
      box.current?.focus();
    }
  }

  const touched = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  function insertEmoji(emoji: string) {
    const element = box.current;
    if (!element || busy) return;
    // The textarea retains its selection while the picker has focus. Let the
    // browser advance past the whole sequence, including modifiers and joins.
    element.setRangeText(emoji, element.selectionStart, element.selectionEnd, "end");
    touched.current = true;
    setWords(element.value);
    element.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!touched.current) setWords(initial);
  }, [initial]);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const fit = (): void => {
      element.style.height = "0px";
      element.style.height = `${element.scrollHeight}px`;
    };
    fit();
    const watcher = new ResizeObserver(fit);
    watcher.observe(element.parentElement ?? element);
    return () => watcher.disconnect();
  }, [words]);

  useEffect(() => {
    if (!focus) return;
    const element = box.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, [focus]);

  async function go(approvedCarrier = false) {
    const text = words.trim();
    if (busy || upload.current || (!text && !picture)) return;
    setError("");
    if (review && !approvedCarrier) return setConfirm(true);
    setConfirm(false);
    let image = picture?.id;
    if (picture?.blob) {
      const controller = new AbortController();
      upload.current = controller;
      setBusy("Uploading…");
      try {
        image = await uploadPicture(picture.blob, controller.signal);
        if (controller.signal.aborted) return;
      } catch {
        setError("Picture upload failed. Check your connection and try again.");
        return;
      } finally {
        upload.current = null;
        setBusy("");
      }
    }
    if (currentRoute.current !== rcs) return setError("The connection changed. Check the send option and try again.");
    if (!onSend(text, image)) return;
    touched.current = false;
    setWords("");
    setPicture(null);
    if (pictures) box.current?.focus({ preventScroll: true });
    if (button.current) reward("decide", button.current);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey && (enterSends() || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      go();
    } else if (event.key === "Escape") {
      if (confirm) setConfirm(false);
      else event.currentTarget.blur();
    }
  }

  return (
    <div className="ib-compose" data-reward
      onDragOver={event => { if (pictures && event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
      onDrop={event => {
        if (!pictures || !event.dataTransfer.files.length) return;
        event.preventDefault();
        void attach(event.dataTransfer.files);
      }}
      onPaste={event => {
        if (!pictures || !event.clipboardData.files.length) return;
        event.preventDefault();
        void attach(event.clipboardData.files);
      }}>
      {error && <p className="ib-attach-error" role="alert">{error}</p>}
      {carrier && confirm && <div className="ib-preview ib-confirm-send" role="group" aria-label="Confirm carrier message">
        <span>{carrier === "Messages" ? "Google Messages may send this reply by SMS." : `No direct RCS connection. Send by ${carrier}?`}</span>
        <button type="button" className="ib-quiet" onClick={() => setConfirm(false)}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={() => go(true)}>{carrier === "Messages" ? "Send reply" : `Send ${carrier}`}</button>
      </div>}
      {picture && <div className="ib-preview">
        <img src={picture.url} alt="Picture ready to send" />
        <span>Picture · {rcs ? "RCS" : "MMS"}</span>
        <button type="button" className="ib-quiet" disabled={!!busy}
          onClick={() => { setPicture(null); setError(""); }}>Remove</button>
      </div>}
      {pictures && <>
        <input hidden type="file" ref={picker} accept="image/jpeg,image/png,image/webp"
          onChange={event => {
            if (event.target.files) void attach(event.target.files);
            event.target.value = "";
          }} />
        <button type="button" className="ib-attach" aria-label="Attach picture" title="Attach, paste or drop a picture"
          disabled={!!busy} onClick={() => picker.current?.click()}>
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
            <rect x="3" y="4" width="18" height="16" rx="4" /><circle cx="9" cy="10" r="1.5" />
            <path d="m5 19 5-5 2 2 5-5 4 4" />
          </svg>
        </button>
      </>}
      <textarea
        ref={box}
        rows={1}
        className="tk-text"
        value={words}
        readOnly={!!busy}
        placeholder={picture ? "Add a caption" : placeholder}
        aria-label={label}
        autoComplete="off"
        enterKeyHint="enter"
        onChange={(event) => {
          touched.current = event.target.value !== "";
          setWords(event.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      {pictures && <EmojiButton disabled={!!busy} onPick={insertEmoji} />}
      <button ref={button} type="button" className="btn btn-primary ib-send"
        aria-label={review ? `Review ${carrier}` : undefined}
        title={pictures && rcs !== undefined ? `${send} via ${carrier ?? "RCS"}` : undefined}
        disabled={!!busy || (!picture && words.trim() === "")} onClick={() => go()}>
        <ArrowUpIcon size={16} />
        {busy || send}
      </button>
    </div>
  );
}
