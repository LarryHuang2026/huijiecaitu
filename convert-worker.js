'use strict';
// A WebP/AVIF conversion allocates a full bitmap and a full-size canvas. Run
// it in a dedicated worker so the offscreen page can terminate a hung job
// instead of letting the next image decode beside it.
self.onmessage = async ({ data }) => {
  const { blob, bestArea = 0, declared = null, maxEdge, maxPixels, oversize, checksum } = data || {};
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
    const width = bitmap.width, height = bitmap.height;
    if (width > maxEdge || height > maxEdge || width * height > maxPixels) throw Error(oversize);
    if (declared && (width !== declared[0] || height !== declared[1])) throw Error(checksum);
    if (width * height <= bestArea) { self.postMessage({ skipped: true, width, height }); return; }
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    const png = await canvas.convertToBlob({ type: 'image/png' });
    self.postMessage({ width, height, blob: png });
  } catch (e) {
    self.postMessage({ error: String(e?.message || e) });
  } finally {
    bitmap?.close?.();
  }
};
