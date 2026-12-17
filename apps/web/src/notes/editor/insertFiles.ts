// Files into a note: dropped, pasted, or picked. Each becomes a block right
// away — standing in with a progress bar while it uploads — and the block
// takes the file's address once the server has it. Only then does it reach
// the Markdown: a block still uploading serializes to nothing.
import type { Editor } from "@tiptap/core";
import { fileKind } from "@josh-os/core";
import { forgetUpload, startUpload, type UploadedFile } from "../files";

let picker: HTMLInputElement | null = null;

/** Opens the device's file picker; `accept` narrows it ("image/*", or "" for anything). */
export function pickFiles(accept: string, onPick: (files: File[]) => void): void {
  // The input lives in the page until the picker closes. One that nothing
  // holds on to can be thrown away by the browser while the picker is still
  // open, and then the chosen file never arrives.
  picker?.remove();
  const input = document.createElement("input");
  picker = input;
  input.type = "file";
  input.multiple = true;
  input.hidden = true;
  if (accept) input.accept = accept;
  const done = () => {
    input.remove();
    if (picker === input) picker = null;
  };
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    done();
    if (files.length > 0) onPick(files);
  };
  input.addEventListener("cancel", done);
  document.body.append(input);
  input.click();
}

/** Places one block per file at `at` (the selection's end by default), uploading each. */
export function insertFiles(editor: Editor, files: File[], at?: number): void {
  if (files.length === 0) return;
  const nodes = files.map((file) => {
    let uploadId = "";
    uploadId = startUpload(file, (result) => settleUpload(editor, uploadId, result));
    return fileKind(file.type, file.name) === "image"
      ? { type: "image", attrs: { src: null, alt: "", title: null, uploadId } }
      : { type: "attachment", attrs: { href: null, name: file.name, uploadId } };
  });
  editor
    .chain()
    .focus()
    .insertContentAt(at ?? editor.state.selection.to, nodes)
    .run();
}

/** Gives the block that stood in for an upload its address; if the block is gone, the file is simply stored. */
export function settleUpload(editor: Editor, uploadId: string, result: UploadedFile): void {
  if (editor.isDestroyed) return;
  const { tr, doc } = editor.state;
  let found = false;
  doc.descendants((node, pos) => {
    if (found || node.attrs.uploadId !== uploadId) return;
    found = true;
    const attrs =
      node.type.name === "image"
        ? { ...node.attrs, src: result.url, uploadId: null }
        : { ...node.attrs, href: result.url, name: result.name, uploadId: null };
    tr.setNodeMarkup(pos, undefined, attrs);
    return false;
  });
  if (found) editor.view.dispatch(tr);
  forgetUpload(uploadId);
}
