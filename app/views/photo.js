// Gets your photo ready when you upload it: cuts off empty (transparent) edges,
// so it sits right beside your introduction, and makes big files small, so the
// page opens fast. Anything it can't read is uploaded as it is.
const MAX_SIDE = 1400; // plenty for a 460px wide picture on a sharp screen

/** The part of the picture that isn't transparent: { x, y, w, h } (null: nothing but transparency). */
export function visibleBox(rgba, width, height, min = 24) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (rgba[(y * width + x) * 4 + 3] <= min) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export async function preparePhoto(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
    const all = canvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
    const ctx = all.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, all.width, all.height);
    const box = visibleBox(ctx.getImageData(0, 0, all.width, all.height).data, all.width, all.height);
    if (!box) return file;
    const trimmed = box.w < all.width || box.h < all.height;
    const out = canvas(box.w, box.h);
    out.getContext("2d").drawImage(all, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    // (Browsers that can't write WebP give a PNG instead, which keeps the transparency too.)
    const blob = await new Promise((done) => out.toBlob(done, "image/webp", 0.9));
    if (!blob || (!trimmed && blob.size >= file.size)) return file;
    const ext = blob.type === "image/webp" ? "webp" : "png";
    return new File([blob], `${(file.name || "photo").replace(/\.[^.]*$/, "")}.${ext}`, { type: blob.type });
  } catch { return file; }
}
