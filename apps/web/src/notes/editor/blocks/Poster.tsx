import { useRef, useState } from "react";
import { DownloadIcon, ExpandIcon } from "../../../ui/icons";
import { FACTION_POSTER as original, FACTION_PREVIEW as preview } from "@josh-os/core";

const alt = "Studio poster.";

export function Poster({ name }: { name: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  const [failed, setFailed] = useState(false);
  const show = () => {
    setOpened(true);
    dialog.current?.showModal();
  };
  const download = (
    <a className="btn btn-primary" href={original} download>
      <DownloadIcon size={17} /> Download PNG
    </a>
  );
  return (
    <article contentEditable={false} className="glass mc-asset rise">
      <button type="button" className="mc-preview" onClick={show} aria-label="Enlarge the studio poster">
        <img draggable={false} width="1440" height="810" src={preview} alt={alt} onError={(event) => {
          if (event.currentTarget.src.endsWith(preview)) event.currentTarget.src = original;
        }} />
      </button>
      <div className="mc-details">
        <h2>{name}</h2>
        <div className="mc-actions">
          <button type="button" className="btn btn-secondary" onClick={show}>
            View poster <ExpandIcon size={16} />
          </button>
          {download}
        </div>
      </div>
      <dialog className="mc-dialog" aria-label="Studio poster" ref={dialog}
        onClick={(event) => { if (event.target === dialog.current) dialog.current.close(); }}>
        <header>
          <a href={original} target="_blank" rel="noopener">Open original <ExpandIcon size={16} /></a>
          <button type="button" className="btn btn-secondary" onClick={() => dialog.current?.close()}>Close</button>
        </header>
        {opened && <img src={failed ? preview : original} alt={alt} onError={() => setFailed(true)} />}
        {failed && <p role="status">The original is unavailable. Showing the preview.</p>}
      </dialog>
    </article>
  );
}
