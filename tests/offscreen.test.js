'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const HuiCore=require('../core');
const script=fs.readFileSync(path.join(__dirname,'..','offscreen.js'),'utf8');

function fixture({stall=false}={}) {
  const imgs=new Map(), decoded=[];
  let live=0, peak=0, closed=0, workers=0, terminated=0;
  const context=vm.createContext({HuiCore,Blob,URL,AbortSignal,setTimeout,clearTimeout,
    chrome:{runtime:{sendMessage:async()=>({}),onMessage:{addListener(){}}}},
    fetch:async url=>new Response(imgs.get(url),{headers:{'content-type':'image/png'}}),
    Worker:class {
      constructor(){this.id=++workers;}
      async postMessage(blob) {
        const [width,height]=HuiCore.imageDimensions(new Uint8Array(await blob.arrayBuffer()),'png');
        decoded.push([width,height]);
        if(stall && this.id===1) return;
        peak=Math.max(peak,++live);
        await new Promise(resolve=>setImmediate(resolve));
        live--; closed++;
        this.onmessage({data:{dimensions:[width,height]}});
      }
      terminate(){terminated++;}
    }
  });
  vm.runInContext(script,context);
  return {
    decoded, workerStats:()=>({workers,terminated}),
    stats:()=>({peak,closed,live}),
    read(w,h,budget=5000) {
      const header=Buffer.from('89504e470d0a1a0a0000000d494844520000000000000000','hex');
      header.writeUInt32BE(w,16); header.writeUInt32BE(h,20);
      const url='https://example.test/'+w+'x'+h+'.png';
      imgs.set(url,header);
      const deadline=Date.now()+budget;
      return context.readImage(url,deadline,deadline);
    }
  };
}

test('oversize dimensions are rejected before native bitmap decoding',async()=>{
  const f=fixture();
  await assert.rejects(f.read(16385,1),/解码安全上限/);
  await assert.rejects(f.read(8000,6000),/解码安全上限/);
  assert.deepEqual(f.decoded,[]);
});

test('4K and square headers are admitted; concurrent reads serialize and close bitmaps',async()=>{
  const f=fixture();
  const results=await Promise.all([f.read(3840,2160),f.read(1000,1000)]);
  assert.deepEqual(results.map(x=>[x.width,x.height,x.ext]),[[3840,2160,'png'],[1000,1000,'png']]);
  assert.deepEqual(f.stats(),{peak:1,closed:2,live:0});
});

test('a hung decoder is terminated and the next image succeeds',async()=>{
  const f=fixture({stall:true});
  await assert.rejects(f.read(100,100,80),/超时/);
  assert.equal((await f.read(120,120)).width,120);
  assert.deepEqual(f.workerStats(),{workers:2,terminated:1});
});
