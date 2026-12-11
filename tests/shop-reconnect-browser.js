const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const {suite}=require('./browser-harness');
const {unzipSync}=require('../vendor/fflate');
const {version}=require('../shop-core');
const legacy=process.argv.includes('--legacy');
const executionTimeout=process.argv.includes('--execution-timeout');
const messageLoss=process.argv.includes('--message-loss') || executionTimeout;
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const card=id=>'<article data-product-id="'+id+'"><h2 data-product-title>Art '+id+'</h2><a href="/hui-product?id='+id+'" data-role="product-image"><img width="90" height="90" src="/art.jpg"></a></article>';
const grid='[data-hui-shop-grid]';
const server=http.createServer((req,res)=>{
  if(req.url==='/art.jpg') {res.setHeader('content-type','image/jpeg');return res.end(jpg);}
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><section><div data-hui-shop-grid>'+card(525)+'</div></section>');
});

(async()=>{
  const extensionPath=fs.mkdtempSync(path.join(os.tmpdir(),'hui-missing-shop-script-'));
  const source=path.resolve(__dirname,'..');
  for(const name of fs.readdirSync(source).filter(x=>/.(js|html|css)$/.test(x)||x==='vendor')) {
    fs.cpSync(path.join(source,name),path.join(extensionPath,name),{recursive:true});
  }
  const manifest=JSON.parse(fs.readFileSync(path.join(source,'manifest.json'),'utf8'));
  if(!messageLoss) for(const entry of manifest.content_scripts) entry.js=entry.js.flatMap(f=>f!=='shop-content.js'?[f]:legacy?['old-shop-content.js']:[]);
  if(messageLoss) {
    const target=path.join(extensionPath,'shop-content.js');
    const code=fs.readFileSync(target,'utf8');
    const listener="if(sender.id!==chrome.runtime.id || sender.tab) return;";
    assert.ok(code.includes(listener));
    fs.writeFileSync(target,code.replace(listener,listener+"\n    if(['SHOP_PING','SHOP_CHECK','SHOP_WAKE_CURRENT'].includes(m?.type)) return;"));
  }
  if(legacy) fs.writeFileSync(path.join(extensionPath,'old-shop-content.js'),
    'globalThis.huiShopListenerVersion='+(version-1)+';\n'+
    'chrome.runtime.onMessage.addListener((m,s,r)=>{if(m.type===\'SHOP_PING\' || m.type===\'SHOP_CHECK\') r({version:'+(version-1)+',link:location.href}); if(m.type===\'SHOP_WAKE\' && m.job) {globalThis.legacyWake=true;r(true);}});');
  fs.writeFileSync(path.join(extensionPath,'manifest.json'),JSON.stringify(manifest));
  const t=suite({extensionPath});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch(), base='http://127.0.0.1:'+server.address().port;
    const p=await h.context.newPage();
    await p.goto(base+'/hui-list?mall_id=73');
    const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());
    async function ping() {
      return h.ui.evaluate(id=>chrome.tabs.sendMessage(id,{type:'SHOP_PING'},{frameId:0}).catch(()=>null),tabId);
    }
    const get=async id=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const wait=(id,fn,why)=>t.wait(async()=>{const b=await get(id);return fn(b)&&b;},why);
    const stopLoop=async id=>h.worker.evaluate(async ({tabId,id})=>{
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      return shopSend(tabId,'SHOP_WAKE',{stop:job});
    },{tabId,id});
    const tickStale=async id=>h.worker.evaluate(async id=>{
      await transaction(s=>{
        s.editBatch(findBatch(s,id)).flow.shop.lastSignal=Date.now()-HuiShop.maxSilence-1000;
        shopHeartbeats.delete(id); // Simulate silence for both the durable and live signals.
        return changed();
      });
      await expireShops();
    },id);
    assert.equal((await ping())?.version,legacy?version-1:undefined);
    const {id}=await h.rpc('LIST_SHOP_START',{tabId,options:{prefix:'1hd-',start:525,digits:5}});
    const first=await wait(id,b=>b.entries[0]?.status==='done','缺少脚本时自动加载、下载第 525 张');
    if(!messageLoss) assert.equal((await ping()).link,p.url());
    assert.equal(first.entries[0].number,'1hd-00525');

    await h.rpc('LIST_PAUSE',{id});
    await p.reload(); // The target document intentionally still lacks shop-content.js.
    assert.equal((await ping())?.version,legacy?version-1:undefined);
    assert.equal((await h.rpc('LIST_SHOP_RESUME',{id,tabId})).id,id);
    const resumed=await wait(id,b=>b.flow.state==='running'&&b.flow.shop.epoch!==first.flow.shop.epoch,'刷新后原批次继续并加载脚本');
    assert.equal(resumed.entries[0].downloadId,first.entries[0].downloadId);
    if(legacy) {
      const read=await h.worker.evaluate(async id=>(await chrome.scripting.executeScript({target:{tabId:id},func:()=>({
        version:globalThis.huiShopListenerVersion,oldWake:!!globalThis.legacyWake})}))[0].result,tabId);
      assert.deepEqual(read,{version,oldWake:false});
    }
    assert.equal(await stopLoop(id),true);
    await p.evaluate(({grid,html})=>document.querySelector(grid).insertAdjacentHTML('beforeend',html),{grid,html:card(526)});
    if(executionTimeout) {
      // Keep this tab's executeScript promise unresolved, like a renderer that
      // stops replying. Other tabs and their downloads still use real Chrome.
      await h.worker.evaluate(tabId=>{
        const original=chrome.scripting.executeScript.bind(chrome.scripting);
        globalThis.huiTestBlocked=0;
        chrome.scripting.executeScript=details=>{
          if(details.target.tabId!==tabId) return original(details);
          globalThis.huiTestBlocked++;
          return new Promise(()=>{});
        };
        globalThis.huiTestRestore=()=>{chrome.scripting.executeScript=original;};
      },tabId);
      await tickStale(id);
      await t.wait(()=>h.worker.evaluate(()=>globalThis.huiTestBlocked>0),'Chrome 注入等待中');
      const other=await h.context.newPage();
      await other.goto(base+'/hui-list?mall_id=74');
      const otherTab=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,other.url());
      const otherJob=await h.rpc('LIST_SHOP_START',{tabId:otherTab});
      await wait(otherJob.id,b=>b.entries[0]?.status==='done','重连等待不阻塞其他批次落盘');
      assert.equal((await get(id)).flow.state,'running','其他批次落盘应早于注入超时');
      // An unresponsive renderer is a wait state; the batch stays collectable
      // and the watchdog gets another attempt instead of demanding a restart.
      const waiting=await wait(id,b=>/没有响应/.test(b.flow.reason||'') && b,'注入超时后进入等待而不是暂停');
      assert.equal(waiting.flow.state,'running');
      assert.equal(waiting.paused,false);
      assert.equal(waiting.flow.shop.reconnectTried,false);
      assert.equal(waiting.flow.shop.reachedEnd,undefined);
      assert.equal(waiting.lastExport,undefined);
      assert.equal(waiting.entries[0].downloadId,first.entries[0].downloadId);
      assert.equal(await h.worker.evaluate(()=>globalThis.huiTestBlocked),1);
      await h.worker.evaluate(()=>globalThis.huiTestRestore());
      await p.evaluate(grid=>document.querySelector(grid).insertAdjacentHTML('afterend','<p data-testid="end-of-list">End</p>'),grid);
      await tickStale(id);
      const finished=await wait(id,b=>b.lastExport?.count===2,'页面恢复后自动重连并导出原批次');
      assert.equal(finished.entries[0].downloadId,first.entries[0].downloadId);
      assert.equal(finished.folder,first.folder);
      const dir=path.join(t.downloads,'绘界采图',first.folder);
      assert.deepEqual(fs.readdirSync(dir).sort(),['1hd-00525.jpg','1hd-00526.jpg','图片标题.xlsx']);
      assert.deepEqual(fs.readFileSync(path.join(dir,'1hd-00526.jpg')),jpg);
      const xml=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,'图片标题.xlsx')))['xl/worksheets/sheet1.xml']).toString();
      for(const [i,n] of [[2,525],[3,526]]) assert.match(xml,new RegExp('r="A'+i+'"[^>]*><is><t[^>]*>1hd-00'+n+'<.*r="B'+i+'"[^>]*><is><t[^>]*>Art '+n+'<'));
      console.log('PASS: injection timeout is diagnosed without blocking other downloads; original batch resumes with same JPG and Excel mapping.');
      return;
    }
    await tickStale(id);
    const recovered=await wait(id,b=>b.entries[1]?.status==='done','失联后自动重连并保存第 526 张');
    assert.equal(recovered.flow.shop.reconnectTried,true);
    assert.notEqual(recovered.flow.shop.epoch,resumed.flow.shop.epoch);
    assert.equal(recovered.entries[0].downloadId,first.entries[0].downloadId);

    assert.equal(await stopLoop(id),true);
    await tickStale(id);
    const paused=await wait(id,b=>b.flow.state==='paused','反复失联后暂停，不进入重连循环');
    assert.equal(paused.flow.shop.epoch,recovered.flow.shop.epoch);
    assert.equal(paused.flow.shop.reachedEnd,undefined);
    assert.equal(paused.lastExport,undefined);
    await p.evaluate(grid=>document.querySelector(grid).insertAdjacentHTML('afterend','<p data-testid="end-of-list">End</p>'),grid);
    await h.rpc('LIST_SHOP_RESUME',{id,tabId});
    const finished=await wait(id,b=>b.lastExport?.count===2,'原目录两张图及 Excel');
    assert.equal(finished.folder,first.folder);
    assert.deepEqual(finished.entries.map(e=>e.downloadId),recovered.entries.map(e=>e.downloadId));
    const dir=path.join(t.downloads,'绘界采图',first.folder);
    assert.deepEqual(fs.readdirSync(dir).sort(),['1hd-00525.jpg','1hd-00526.jpg','图片标题.xlsx']);
    const xml=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,'图片标题.xlsx')))['xl/worksheets/sheet1.xml']).toString();
    for(const [i,n] of [[2,525],[3,526]]) assert.match(xml,new RegExp('r="A'+i+'"[^>]*><is><t[^>]*>1hd-00'+n+'<.*r="B'+i+'"[^>]*><is><t[^>]*>Art '+n+'<'));
    const scenario=messageLoss?'isolated bridge works without ping/check/wake replies':legacy?'legacy listener repaired without using its wake response':'missing script auto-load';
    console.log('PASS: '+scenario+'; same batch resumes; automatic reconnect is bounded; original downloads and XLSX A/B preserved.');
  } finally {await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
