'use strict';
self.onmessage=async ({data})=>{
  let bitmap, dimensions;
  try {
    const {raw=data,resizeWidth}=data;
    bitmap=resizeWidth
      ? await createImageBitmap(raw,{resizeWidth,resizeQuality:'low'})
      : await createImageBitmap(raw);
    dimensions=[bitmap.width,bitmap.height];
  } catch { /* The caller reports an invalid bitmap. */ }
  finally {bitmap?.close();}
  self.postMessage({dimensions});
};
