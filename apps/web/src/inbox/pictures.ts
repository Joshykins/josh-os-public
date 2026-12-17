export const pictureUrl = (id: string) => "/api/phone/pictures/" + encodeURIComponent(id);

/** Re-encode locally to strip metadata and fit the carrier budget. */
export async function preparePicture(file: File): Promise<Blob> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Choose a PNG, JPEG or WebP image.");
  if (file.size > 25 * 1024 * 1024) throw new Error("Choose an image under 25 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Couldn’t prepare this picture.");
    let scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    for (let pass = 0; pass < 6; pass++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.9, 0.76]) {
        const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
        if (jpeg && jpeg.size <= 280_000) return jpeg;
      }
      scale *= 0.75;
    }
    throw new Error("Try a smaller crop.");
  } finally {
    bitmap.close();
  }
}

export async function uploadPicture(jpeg: Blob, signal: AbortSignal): Promise<string> {
  const response = await fetch("/api/phone/pictures", { method: "POST", body: jpeg, signal });
  if (!response.ok) throw new Error("Picture upload failed.");
  const { id } = await response.json();
  if (typeof id !== "string" || !id) throw new Error("Missing picture.");
  return id;
}
