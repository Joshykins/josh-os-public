import { describe, expect, it } from "vitest";
import { attachmentIds, FILE_HREF, fileExt, fileKind, filePath, formatBytes, mimeFor } from "./files";

describe("FILE_HREF", () => {
  it("matches a file link with or without its name, on any host", () => {
    expect("http://127.0.0.1:17872/file/abc-1/photo.png".match(FILE_HREF)?.[1]).toBe("abc-1");
    expect("https://x.up.railway.app/file/abc_2".match(FILE_HREF)?.[1]).toBe("abc_2");
    expect("/file/abc3/a%20b.pdf".match(FILE_HREF)?.[1]).toBe("abc3");
    expect("/note/abc3.md".match(FILE_HREF)).toBeNull();
  });
});

describe("filePath", () => {
  it("encodes the name and keeps it one segment", () => {
    expect(filePath("id1", "my photo.png")).toBe("/file/id1/my%20photo.png");
    expect(filePath("id1", "a/b.txt")).toBe("/file/id1/a-b.txt");
    expect(filePath("id1", "")).toBe("/file/id1");
  });
});

describe("attachmentIds", () => {
  it("finds embedded images and file links once each, in order", () => {
    const body = [
      "![shot](http://h/file/f1/shot.png)",
      "Listen: [talk.mp3](http://h/file/f2/talk.mp3)",
      "Again [shot](http://h/file/f1/shot.png) and a note [n](http://h/note/n1.md)",
      "Prose mentioning /file/f9/nothing is not a link.",
    ].join("\n\n");
    expect(attachmentIds(body)).toEqual(["f1", "f2"]);
  });
});

describe("fileKind", () => {
  it("reads the media type, falling back to the name", () => {
    expect(fileKind("image/png", "x.png")).toBe("image");
    expect(fileKind("", "clip.mp3")).toBe("audio");
    expect(fileKind("application/octet-stream", "movie.webm")).toBe("video");
    expect(fileKind("application/pdf", "doc")).toBe("pdf");
    expect(fileKind(null, "notes.md")).toBe("text");
    expect(fileKind("application/json", "data.json")).toBe("text");
    expect(fileKind(null, "archive.zip")).toBe("file");
    expect(fileKind(null, "mystery")).toBe("file");
  });
});

describe("mimeFor / fileExt", () => {
  it("knows common extensions and shrugs at the rest", () => {
    expect(fileExt("A/B/C.JPG")).toBe("jpg");
    expect(fileExt(".hidden")).toBe("");
    expect(mimeFor("song.flac")).toBe("audio/flac");
    expect(mimeFor("what")).toBe("application/octet-stream");
  });
});

describe("formatBytes", () => {
  it("picks a unit and one decimal under ten", () => {
    expect(formatBytes(812)).toBe("812 B");
    expect(formatBytes(4300)).toBe("4.2 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatBytes(120 * 1024 * 1024)).toBe("120 MB");
    expect(formatBytes(-1)).toBe("");
  });
});
