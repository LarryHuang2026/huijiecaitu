'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {suite}=require('./browser-harness');

const url='http://127.0.0.1:11111/hui-list';
const asset='http://127.0.0.1:11111/ui-only.jpg';
const photo=frame=>'<img id="photo" width="100" height="80" src="/'+frame+'.jpg" alt="'+frame+' artwork" onclick="this.dataset.nativeClick=1">';
const jpeg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const detailsURL=/批次明细(?: \(\d+\))?\.json$/;
const collect=async cdp=>{
  await cdp.send('HeapProfiler.collectGarbage');
  const {usedSize}=await cdp.send('Runtime.getHeapUsage');
  const {nodes}=await cdp.send('Memory.getDOMCounters');
  return {heapMiB:+(usedSize/1048576).toFixed(2),nodes};
};

(async()=>{
  const t=suite({extraArgs:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const h=await t.launch(), p=await h.context.newPage();
    await p.route('**/*',r=>r.request().url()===url?r.fulfill({body:photo('top')+'<iframe src="/frame"></iframe><div id="paint">initial</div>',contentType:'text/html'}):
      r.request().url().endsWith('/frame')?r.fulfill({body:photo('frame'),contentType:'text/html'}):
      ['/top.jpg','/frame.jpg'].includes(new URL(r.request().url()).pathname)?r.fulfill({body:jpeg,contentType:'image/jpeg'}):r.abort());
    await p.goto(url);
    const frame=p.frameLocator('iframe');
    await frame.locator('#photo').waitFor();
    assert.equal(await p.locator('html.click-image-extension-on').count(),0);
    assert.equal(await frame.locator('html.click-image-extension-on').count(),0);
    // Only the top frame gets the static shop scripts. Capture opts into all frames.
    await h.rpc('ENABLE',{enabled:true});
    await p.locator('html.click-image-extension-on').waitFor({state:'attached'});
    await frame.locator('html.click-image-extension-on').waitFor({state:'attached'});
    const cdp=await h.context.newCDPSession(p), worlds=[];
    cdp.on('Runtime.executionContextCreated',({context:c})=>{if(c.origin===h.ext) worlds.push(c.id);});
    await cdp.send('Runtime.enable');
    assert.equal(worlds.length,2,'顶层和 iframe 都应保留点图能力');
    const isolated=async (contextId,expression)=>{
      const r=await cdp.send('Runtime.evaluate',{contextId,expression,returnByValue:true,awaitPromise:true});
      assert.ok(!r.exceptionDetails,JSON.stringify(r.exceptionDetails));
      return r.result.value;
    };
    const frames=await Promise.all(worlds.map(id=>isolated(id,'location.pathname')));
    assert.deepEqual(frames.sort(),['/frame','/hui-list']);
    for(const id of worlds) await isolated(id,"globalThis.stateEvents=0;chrome.storage.onChanged.addListener((c,a)=>{if(a==='local'&&c.huiIndexV2) stateEvents++});true");
    const photos=[p.locator('#photo'),frame.locator('#photo')];
    for(const image of photos) await image.click();
    const readItems=async()=> (await h.rpc('GET')).state.items;
    const picked=await t.wait(async()=>{
      const items=await readItems();
      return items.length===2 && items.map(item=>item.title).sort();
    },'网页及 iframe 各收藏一张图片');
    assert.deepEqual(picked,['frame artwork','top artwork']);
    for(const image of photos) assert.equal(await image.getAttribute('data-native-click'),null,'开启后拦截点图');
    const before=await collect(cdp);
    await h.worker.evaluate(async asset=>{
      const entries=Array.from({length:2200},(_,i)=>({id:'e'+i,number:'1hd-'+String(i+1).padStart(5,'0'),title:'商品 '+i,
        status:'collected',key:'fixture:'+i,preview:asset, pageUrl:'http://127.0.0.1:11111/hui-product?id='+i,candidates:[asset]}));
      const b={id:'resource-test',folder:'resource-test',mode:'image_only',entries,paused:true,
        flow:{kind:'collect',state:'stopped',revision:HuiList.revision,pages:{first:true},scope:'http://127.0.0.1:11111/hui-list'}};
      await transaction(s=>{s.addBatch(b);return changed();});
    },asset);
    await h.ui.locator('#batch-resource-test').waitFor();
    const afterSeed=await collect(cdp);
    // Keep the page rendering while repeatedly changing large, real extension state.
    const writes=h.worker.evaluate(async()=>{
      for(let i=0;i<18;i++) {
        await transaction(s=>{const b=s.editBatch(findBatch(s,'resource-test'));s.editEntry(b,i).title+=' changed';return changed();});
        await new Promise(resolve=>setTimeout(resolve,35));
      }
    });
    await p.evaluate(async()=>{for(let i=0;i<24;i++) await new Promise(resolve=>requestAnimationFrame(()=>{document.querySelector('#paint').textContent='frame '+i;resolve();}));});
    await writes;
    const received=await Promise.all(worlds.map(id=>isolated(id,'stateEvents')));
    const after=await collect(cdp);
    assert.equal(await p.locator('#paint').textContent(),'frame 23');
    const availability=await Promise.all(worlds.map(id=>isolated(id,"chrome.storage.local.get('huiIndexV2').then(r=>!!r.huiIndexV2,()=>false)")));
    await h.rpc('ENABLE',{enabled:false});
    await p.locator('html.click-image-extension-on').waitFor({state:'detached'});
    await frame.locator('html.click-image-extension-on').waitFor({state:'detached'});
    for(const image of photos) {
      await image.click();
      assert.equal(await image.getAttribute('data-native-click'),'1','关闭后不拦截点图');
    }
    assert.equal((await readItems()).length,2);
    const card=h.ui.locator('#batch-resource-test');
    await card.getByText('各图片状态',{exact:true}).click();
    await card.locator('li').first().waitFor();
    const detailNodes=await card.locator('li').count();
    assert.equal(await card.locator('li').first().textContent(),'1hd-00001 · 已收录');
    if(detailNodes<=80) {
      await card.getByRole('button',{name:'下一页状态'}).click();
      await card.getByText('1hd-00081 · 已收录',{exact:true}).waitFor();
    }
    for(let i=1;i<=3;i++) await h.rpc('LIST_DETAILS',{id:'resource-test'});
    const records=await t.wait(async()=>{
      const rows=await h.worker.evaluate(()=>chrome.downloads.search({state:'complete'}));
      const details=rows.filter(x=>detailsURL.test(x.filename));
      return details.length===3 && details;
    },'三个批次明细真实落盘');
    assert.equal(records.length,3);
    assert.ok(records.every(x=>x.url.startsWith('blob:')));
    const retained=await t.wait(async()=>{
      const readable=await h.worker.evaluate(async urls=>{
        const get=async url=>fetch(url).then(async r=>{await r.body?.cancel().catch(()=>{});return r.ok;},()=>false);
        return Promise.all(urls.map(get));
      },records.map(x=>x.url));
      return readable.every(x=>!x) && { count:0 };
    },'三个批次明细保存后应撤销 Blob URL',5000);
    console.log(JSON.stringify({before,afterSeed,after,received,availability,detailNodes,retained:retained.count}));
    assert.deepEqual(received,[0,0],'批次更新不应广播到页面或 iframe');
    assert.deepEqual(availability,[false,false],'网页内容脚本不需要下载数据库');
    assert.ok(detailNodes<=80,'展开大批次时只绘制当前明细页');
  } finally {await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
