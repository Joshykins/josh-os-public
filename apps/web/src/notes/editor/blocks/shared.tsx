import type { ReactNode } from "react";
import type { Upload } from "../../files";

/** The bit of the Markdown serializer state a block needs. */
export interface MarkdownState {
  write: (text: string) => void;
  closeBlock: (node: unknown) => void;
}

/** A small text action on a block's head row. */
export function HeadButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="nt-head-btn">
      {children}
    </button>
  );
}

/** A file still on its way up: the bar fills; a failure offers a retry. */
export function UploadFace({
  kindLabel,
  name,
  upload,
  onRetry,
  onRemove,
}: {
  kindLabel: string;
  name: string;
  upload: Upload | null;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const progress = upload?.progress ?? 0;
  const error = upload?.error ?? (upload === null ? "This upload was interrupted." : null);
  return (
    <div className="nt-upload">
      <div className="nt-head">
        <span className="nt-kind">{kindLabel}</span>
        <span className="nt-head-name">{name}</span>
        {error ? (
          <>
            {upload ? (
              <HeadButton label="Try the upload again" onClick={onRetry}>
                Retry
              </HeadButton>
            ) : null}
            <HeadButton label="Remove this block" onClick={onRemove}>
              Remove
            </HeadButton>
          </>
        ) : (
          <span className="nt-head-meta">{Math.round(progress * 100)}%</span>
        )}
      </div>
      {error ? (
        <span className="nt-error">{error}</span>
      ) : (
        <span className="nt-bar" role="progressbar" aria-valuenow={Math.round(progress * 100)}>
          <i style={{ width: `${Math.max(2, progress * 100)}%` }} />
        </span>
      )}
    </div>
  );
}
