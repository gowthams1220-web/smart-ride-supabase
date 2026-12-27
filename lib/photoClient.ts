"use client";
import { MAX_PHOTO_BYTES, validateDriverPhotoDataUrl } from "./validation";

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read image file. Please select a valid PNG or JPEG photo."));
    };
    img.src = url;
  });
}

/**
 * Resizes and compresses a driver profile image in the browser to a JPEG data URL <= 200 KB.
 */
export async function compressPhotoToJpegDataUrl(
  file: File,
  maxBytes = MAX_PHOTO_BYTES,
): Promise<{ dataUrl: string; bytes: number }> {
  const img = await loadImage(file);
  const srcW = img.naturalWidth || img.width || 1;
  const srcH = img.naturalHeight || img.height || 1;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas image processing is unavailable in this browser.");

  const scales = [480, 360, 260, 180];
  const qualities = [0.84, 0.7, 0.56, 0.42, 0.3];

  for (const maxDim of scales) {
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    canvas.width = Math.max(1, Math.round(srcW * scale));
    canvas.height = Math.max(1, Math.round(srcH * scale));
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    for (const q of qualities) {
      const dataUrl = canvas.toDataURL("image/jpeg", q);
      const checked = validateDriverPhotoDataUrl(dataUrl);
      if (checked.ok && checked.bytes <= maxBytes) {
        return { dataUrl: checked.dataUrl, bytes: checked.bytes };
      }
    }
  }

  throw new Error("Photo is still larger than 200 KB after compression. Please pick a smaller image.");
}
