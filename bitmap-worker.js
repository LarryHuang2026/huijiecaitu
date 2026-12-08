'use strict';
self.onmessage=async ({data})=>{
  let bitmap, dimensions;
  try {
    bitmap=await createImageBitmap(data);
    dimensions=[bitmap.width,bitmap.height];
  } catch { /* The caller reports an invalid bitmap. */ }
  finally {bitmap?.close();}
  self.postMessage({dimensions});
};
