import { useSyncExternalStore } from "react";
import { newId } from "@josh-os/core";
import { FILE_HREF, fileKind, filePath, type FileKind, type StoredFile } from "@josh-os/core";

/**
 * Files that go into notes — pictures, sound, video, documents — are stored
 * on the server (`POST /file`) and served back at `/file/<id>/<name>`. The
 * note's Markdown keeps only the link. This module uploads, and tracks every
 * upload in flight so the block standing in for the file can show it filling.
 */

export interface UploadedFile extends StoredFile {
  /** What the note links: the file's path on whichever server serves the app. */
  url: string;
}

/**
 * A stored file's address. Kept as a path, not a full URL, so a note keeps
 * working when the app is reached at another address.
 */
export function fileUrl(id: string, name: string): string {
  return filePath(id, name);
}

/**
 * Where to load a linked file from. Notes written by the old app carry the
 * full address of the server they were written on; a link that points at a
 * stored file is read from this server first, with the original as a
 * fallback (see `fallbackSrc`).
 */
export function localSrc(href: string): string {
  const path = href.split(/[?#]/)[0]!;
  if (!/^https?:\/\//i.test(href) || !FILE_HREF.test(path)) return href;
  try {
    const url = new URL(href);
    return url.origin === location.origin ? href : url.pathname;
  } catch {
    return href;
  }
}

/** The address to try when `localSrc(href)` fails to load; null when there is no other. */
export function fallbackSrc(href: string): string | null {
  return localSrc(href) === href ? null : href;
}

export interface Upload {
  id: string;
  file: File;
  kind: FileKind;
  /** 0..1 while sending; 1 once the server has it. */
  progress: number;
  /** Set when the upload failed; the block offers a retry. */
  error: string | null;
  result: UploadedFile | null;
}

const uploads = new Map<string, Upload>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, Upload> = uploads;

function emit(): void {
  snapshot = new Map(uploads);
  for (const listener of listeners) listener();
}

function patch(id: string, changes: Partial<Upload>): void {
  const current = uploads.get(id);
  if (!current) return;
  uploads.set(id, { ...current, ...changes });
  emit();
}

/** The uploads in flight or just finished; re-renders the caller when any changes. */
export function useUploads(): ReadonlyMap<string, Upload> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
  );
}

/** Sends one file. Progress is reported as it goes (XHR: fetch cannot report upload progress). */
export function sendFile(file: File, onProgress?: (fraction: number) => void): Promise<UploadedFile> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/file");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    if (file.type) xhr.setRequestHeader("content-type", file.type);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(Math.min(1, event.loaded / event.total));
    };
    xhr.onerror = () => reject(new Error("Couldn't reach the server."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(
          new Error(
            xhr.status === 413
              ? "That file is too large."
              : xhr.status === 401
                ? "Sign in again to upload."
                : `Upload failed (${xhr.status}).`,
          ),
        );
        return;
      }
      try {
        const stored = JSON.parse(xhr.responseText) as StoredFile;
        resolve({ ...stored, url: fileUrl(stored.id, stored.name) });
      } catch {
        reject(new Error("The server answered with something unexpected."));
      }
    };
    xhr.send(file);
  });
}

/** Starts an upload and tracks it; the id names it on the block placed in the note meanwhile. */
export function startUpload(file: File, onDone: (result: UploadedFile) => void): string {
  const id = newId();
  uploads.set(id, { id, file, kind: fileKind(file.type, file.name), progress: 0, error: null, result: null });
  emit();
  run(id, onDone);
  return id;
}

export function retryUpload(id: string, onDone: (result: UploadedFile) => void): void {
  if (!uploads.has(id)) return;
  patch(id, { error: null, progress: 0 });
  run(id, onDone);
}

export function forgetUpload(id: string): void {
  if (uploads.delete(id)) emit();
}

function run(id: string, onDone: (result: UploadedFile) => void): void {
  const current = uploads.get(id);
  if (!current) return;
  sendFile(current.file, (fraction) => patch(id, { progress: fraction })).then(
    (result) => {
      patch(id, { progress: 1, result });
      onDone(result);
    },
    (error: Error) => patch(id, { error: error.message }),
  );
}
