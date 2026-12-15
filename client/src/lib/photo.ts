export const MAX_PHOTOS = 4;
const MAX_SIDE = 1600;
const MAX_CHARS = 800_000; // about 600 KB as a JPEG; four of these fit in one request

/** Shrinks a camera photo to a JPEG data URL that is still readable (a bill, say) but quick to send */
export async function shrinkPhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((ok, fail) => {
      img.onload = () => ok();
      img.onerror = () => fail(new Error(`${file.name} could not be opened as an image`));
      img.src = url;
    });
    for (let side = MAX_SIDE; side >= 600; side = Math.round(side * 0.8)) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(img.naturalWidth * k));
      cv.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = cv.getContext('2d')!;
      g.fillStyle = '#fff'; // a transparent PNG would turn black
      g.fillRect(0, 0, cv.width, cv.height);
      g.drawImage(img, 0, 0, cv.width, cv.height);
      for (const quality of [0.8, 0.65, 0.5]) {
        const out = cv.toDataURL('image/jpeg', quality);
        if (out.length <= MAX_CHARS) return out;
      }
    }
    throw new Error(`${file.name} is too large`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
