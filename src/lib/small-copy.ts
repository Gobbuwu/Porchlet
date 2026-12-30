import { IMAGE_TYPES, SMALL_COPY } from "@/lib/files";

/**
 * A copy of an image for the frames, drawn in the uploader's browser (ADR 0074 decision 8): the
 * server never opens a stranger's picture. null when there is none to send: not an image, or one
 * this browser can't draw. The upload goes on without it.
 */
export async function smallCopy(file: File): Promise<File | null> {
  if (!IMAGE_TYPES.includes(file.type)) return null;
  try {
    const bitmap = await createImageBitmap(file);
    // Smaller and coarser until it fits.
    for (let width = Math.min(SMALL_COPY.width, bitmap.width); width >= 1; width = Math.floor(width * 0.7)) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = Math.max(1, Math.round((bitmap.height * width) / bitmap.width));
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.8, 0.5]) {
        let blob = await encode(canvas, "image/webp", quality);
        // A browser that can't write WebP hands back a PNG instead.
        if (blob?.type !== "image/webp") {
          // JPEG has no transparency: paint the page's colour behind the picture.
          context.globalCompositeOperation = "destination-over";
          context.fillStyle = "#070605";
          context.fillRect(0, 0, canvas.width, canvas.height);
          blob = await encode(canvas, "image/jpeg", quality);
        }
        if (blob && blob.size <= SMALL_COPY.bytes) return new File([blob], file.name, { type: blob.type });
      }
    }
    return null;
  } catch {
    return null;
  }
}

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}
