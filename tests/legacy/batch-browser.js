const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { suite } = require('./browser-harness');
const { unzipSync } = require('../vendor/fflate');
const jpeg = fs.readFileSync(path.join(__dirname,'test.jpg'));
const small = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTe8AAAAASUVORK5CYII=','base64');
let repaired = false;
let holdFirst;
const hits = new Map();
const card = (i, failing = false, src = '/tiny.png?id='+i) => '<article data-product-id="'+i+'"><a class="photo" href="/detail?id='+i+'"><img id="img'+i+'" src="'+src+'" data-full="/file/'+i+'.'+(failing?'jpg':'png')+'" '+(i===1?'srcset="'+src+' 1x, /smaller.png?id=1 2x"':'')+' alt="Alt '+i+'"><span id="over'+i+'" class="cover"></span></a><h2 data-product-title="Title '+i+'">Title '+i+'</h2><button id="btn'+i+'" onclick="this.dataset.clicked=1">Action</button></article>';
const html = '<meta charset="utf-8"><style>article{display:inline-block;margin:4px}.photo{position:relative;display:block}.photo img,.bg{display:block;width:100px;height:80px}.cover{position:absolute;inset:0}.bg{background-image:url(/file/11.png)}</style><script>window.addEventListener("pointerup",e=>{if(e.target.className==="cover")location.href="/pointerup-redirect"},true);window.addEventListener("click",e=>{if(e.target.className==="cover")location.href="/redirect"},true)</script><div id="blank" style="height:30px"></div>'+Array.from({length:10},(_,i)=>card(i+1)).join('')+card(12,true,'/invalid-preview.jpg')+'<div id="background" class="bg"></div><iframe src="/frame"></iframe>';
const server = http.createServer(async (req,res) => {
  try {
    const url = req.url;
    hits.set(url,(hits.get(url)||0)+1);
    if (url.startsWith('/tiny.png') || url.startsWith('/smaller.png')) {res.setHeader('content-type','image/png'); return res.end(small);}
    if (url.startsWith('/file/') && (url !== '/file/12.jpg' || repaired)) {
      if (url === '/file/1.png' && holdFirst) await holdFirst;
      res.setHeader('content-type','image/jpeg'); return res.end(jpeg);
    }
    if (url === '/invalid-preview.jpg') {res.setHeader('content-type','image/jpeg'); return res.end('<html>image/jpeg header cannot make this HTML a JPG</html>');}
    res.setHeader('content-type','text/html; charset=utf-8');
    res.end(url === '/' ? html : url === '/frame' ? '<img id="frameimg" width="100" height="80" src="/file/13.png" alt="Frame image">' : '<title>Destination</title>');
  } catch(e) {res.destroy(e);}
});
(async()=>{
  const t = suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base = 'http://127.0.0.1:'+server.address().port+'/';
  const read = async h => (await h.rpc('GET')).state;
  const snap = async (h,id) => (await read(h)).batches.find(x=>x.id===id);
  const disk = b => path.join(t.downloads,'绘界采图',b.folder);
  const xml = (b,name) => Buffer.from(unzipSync(fs.readFileSync(path.join(disk(b),name)))['xl/worksheets/sheet1.xml']).toString();
  let releaseFirst;
  try {
    let h = await t.launch();
    console.log('已加载扩展',h.ext);
    const popup = await h.context.newPage(); await popup.goto(h.ext+'/popup.html');
    await popup.setViewportSize({width:354,height:450});
    await popup.getByText('已关闭',{exact:true}).waitFor();
    const toggle = popup.getByRole('switch',{name:'点图收藏'});
    await toggle.focus(); await popup.keyboard.press('Space');
    await popup.getByText('已开启',{exact:true}).waitFor();
    assert.equal(await toggle.isChecked(),true);
    assert.equal(await toggle.evaluate(node => node === document.activeElement), true);
    await h.ui.getByText('已开启',{exact:true}).waitFor();
    const page = await h.context.newPage(); await page.goto(base);
    await page.locator('html.click-image-extension-on').waitFor({state:'attached'});
    await page.locator('#blank').click(); await page.locator('h2').first().click(); await page.locator('#btn1').click();
    assert.equal(await page.locator('#btn1').getAttribute('data-clicked'),'1');
    assert.equal((await read(h)).items.length,0);
    const {x,y,width,height}=await page.locator('#over1').boundingBox();
    await page.mouse.move(x+width/2,y+height/2); await page.mouse.down();
    await page.mouse.move(x+width/2+20,y+height/2,{steps:4}); await page.mouse.up();
    assert.equal((await read(h)).items.length,0,'拖动不收藏');
    if(page.url()!==base) {await page.goto(base); await page.locator('html.click-image-extension-on').waitFor({state:'attached'});}
    for (let i=1;i<=10;i++) await page.locator('#over'+i).click();
    await t.wait(async()=> (await read(h)).items.length===10,'列表收藏 10 张');
    assert.equal(page.url(),base);
    await page.locator('#over1').click();
    await page.getByText('已收藏 · 共 10 张').waitFor();
    assert.equal((await read(h)).items.length,10);
    await popup.getByText('已收藏 10 张',{exact:true}).waitFor();
    assert.equal(hits.get('/file/1.png'),undefined,'collect must not fetch original');
    assert.deepEqual(fs.readdirSync(t.downloads),[],'collect must not auto-download');
    await page.reload(); await page.locator('html.click-image-extension-on').waitFor({state:'attached'});
    assert.equal((await read(h)).items.length,10);
    const all = (await read(h)).items;
    assert.deepEqual(all.map(x=>x.title),Array.from({length:10},(_,i)=>'Title '+(i+1)));
      assert.equal(await h.ui.locator('#prefix').inputValue(),'1hd-');
      assert.equal(await h.ui.locator('#digits').inputValue(),'5');
      await h.ui.locator('#prefix').fill('');
      await h.ui.locator('#digits').fill('4');
    await h.ui.getByRole('button',{name:'应用编号'}).click();
    await t.wait(async()=>(await read(h)).items.at(-1)?.number==='0010','UI 批量编号');
    holdFirst = new Promise(r=>{releaseFirst=r;});
    await h.ui.getByRole('button',{name:'下载全部收藏'}).click();
    const created = await t.wait(async()=>(await read(h)).batches[0],'UI 启动批次');
    await h.rpc('EDIT',{id:all[0].id,number:'Changed',title:'Changed title'});
    await t.wait(async()=>hits.has('/file/1.png') && (await snap(h,created.id)).entries[0].status==='preparing','首图已请求，尚未交给 Chrome');
    await h.rpc('PAUSE',{id:created.id});
    releaseFirst();
    await t.wait(async()=>{
      const b=await snap(h,created.id); return b.paused && !b.entries.some(e=>['preparing','submitting','downloading'].includes(e.status)) && b.entries.some(e=>e.status==='queued');
    },'暂停后不再派发');
    const pausedFirst=(await snap(h,created.id)).entries[0];
    assert.equal(pausedFirst.status,'queued','暂停前尚未提交的图片必须回队');
    assert.equal(pausedFirst.downloadId,undefined);
    assert.equal(fs.existsSync(path.join(disk(created),'0001.jpg')),false);
    await h.ui.locator('#batch-'+created.id).getByText('已暂停 · 仍有图片待下载').waitFor();
    assert.ok(await h.ui.locator('#batch-'+created.id+' progress').evaluate(p=>p.value<p.max));
    console.log('暂停后重启浏览器；校验收藏、编号及批次');
    await h.context.close();
    h = await t.launch();
    assert.equal((await read(h)).items.length,10);
    assert.equal((await snap(h,created.id)).paused,true);
    await h.rpc('RESUME',{id:created.id});
    const done = await t.wait(async()=>{
      const b=await snap(h,created.id);
      if (b.entries.some(e=>e.status==='failed') || b.exportError) throw Error(JSON.stringify(b));
      return b.lastExport?.count===10 && b;
    },'续跑完成及自动导出',85000);
    await h.ui.locator('#batch-'+created.id).getByText('全部完成',{exact:true}).waitFor();
    await h.ui.locator('#batch-'+created.id).getByText('Excel：完整 Excel 已保存').waitFor();
    const sheet = xml(done,'图片标题.xlsx');
    const names = fs.readdirSync(disk(done)); assert.equal(names.length,11);
    for (let i=1;i<=10;i++) {
      const n=String(i).padStart(4,'0');
      assert.ok(names.includes(n+'.jpg'), n);
      assert.ok(fs.readFileSync(path.join(disk(done),n+'.jpg')).equals(jpeg));
      assert.match(sheet,new RegExp('r="A'+(i+1)+'"[^>]*><is><t[^>]*>'+n+'</t>'));
      assert.match(sheet,new RegExp('r="B'+(i+1)+'"[^>]*><is><t[^>]*>Title '+i+'</t>'));
    }
    const savedIds = [...done.entries.map(e=>e.downloadId), done.lastExport.downloadId];
    assert.ok(savedIds.every(Number.isInteger));
    // Age a real receipt and substitute only Chrome's state for that one ID.
    // This checks the reconciliation path without waiting a physical 24 hours.
    const aged = await h.worker.evaluate(async ({bid, id}) => {
      const original=chrome.downloads.search;
      const search=original.bind(chrome.downloads);
      const [receipt]=await search({id});
      try {
        chrome.downloads.search=q=>q.id===id ? Promise.resolve([{...receipt,state:'in_progress'}]) : search(q);
        await transaction(s=>{
          const e=s.editEntry(s.editBatch(findBatch(s,bid)),0);
          e.status='downloading'; e.updatedAt=Date.now()-25*3600000;
          return changed();
        });
        await reconcile();
        return transaction(s=>result(findBatch(s,bid).entries[0]));
      } finally {
        chrome.downloads.search=original;
        await reconcile();
      }
    },{bid:created.id,id:savedIds[0]});
    assert.deepEqual([aged.status,aged.browserPending,aged.downloadId],['downloading',true,savedIds[0]]);
    await t.wait(()=>h.worker.evaluate(async ids=>{
      const all=await Promise.all(ids.map(async id=>{
        const [item]=await chrome.downloads.search({id});
        if (!item?.url.startsWith('blob:') || item.state!=='complete') return false;
        let response;
        try { response=await fetch(item.url); } catch { return true; }
        await response.body?.cancel().catch(()=>{});
        return false;
      }));
      return all.every(Boolean);
    },savedIds),'10 张图片和 1 份 Excel 下载完成后均释放 Blob',8000);
    console.log('10 张文件与 Excel 逐行核对通过；JPG 内容优先于 URL 后缀；编号和标题已冻结');
    const p2 = await h.context.newPage(); await p2.goto(base);
    await p2.locator('html.click-image-extension-on').waitFor({state:'attached'});
    await p2.locator('#over12').click();
    await p2.locator('#background').click();
    await p2.frameLocator('iframe').locator('#frameimg').click();
    await t.wait(async()=>(await read(h)).items.length===13,'HTML候选、CSS和 iframe 收藏');
    const more=(await read(h)).items.slice(10);
    await h.rpc('EDIT',{id:more[0].id,number:'Bad-test'});
    await h.rpc('EDIT',{id:more[1].id,number:'Backdrop'});
    await h.rpc('EDIT',{id:more[2].id,number:'Frame'});
    const retry = await h.rpc('START',{ ids:more.slice(0,2).map(x=>x.id), mode:'image_title' });
    const part = await t.wait(async()=>{const b=await snap(h,retry.id);return b.entries[0].status==='failed' && b.entries[1].status==='done' && b;},'HTML 失败且背景图成功');
    assert.match(part.entries[0].error,/网页或文本|实际内容/);
    await h.ui.locator('#batch-'+retry.id).getByText('本轮结束 · 有失败待重试').waitFor();
    await h.ui.locator('#batch-'+retry.id).getByRole('button',{name:'导出成功项 Excel'}).click();
    const exported = await t.wait(async()=>{
      const b=await snap(h,retry.id);
      if (b.exportError) throw Error('部分表格：' + b.exportError);
      return b.lastExport?.count===1 && b;
    },'部分表格').catch(async e=>{ console.error('部分表格诊断：',await snap(h,retry.id),await h.ui.locator('#message').textContent()); throw e; });
    const partial = xml(exported,path.basename(exported.lastExport.path));
    assert.match(partial,/Backdrop/); assert.doesNotMatch(partial,/Bad-test/);
    await h.ui.locator('#batch-'+retry.id).getByText('Excel：仅已导出部分成功项').waitFor();
    const oldId=part.entries[1].downloadId;
    repaired = true;
    // Legacy-style ACK: the real worker processes the command, but the page gets only {ok:true}.
    const faults=[];
    h.ui.on('pageerror',error=>faults.push(error.message));
    await h.ui.evaluate(()=>{
      const send=chrome.runtime.sendMessage.bind(chrome.runtime);
      window.testRetryRequests=0;
      chrome.runtime.sendMessage=async (message,...args)=>{
        if (message.type!=='RETRY') return send(message,...args);
        window.testRetryRequests++;
        const reply=await send(message,...args);
        return reply?.ok ? {ok:true} : reply;
      };
    });
    const retryCard=h.ui.locator('#batch-'+retry.id);
    await retryCard.getByRole('button',{name:'重试失败项'}).click();
    const notice=h.ui.locator('#message');
    await notice.getByText(/未返回排队数量|Cannot read properties/).waitFor();
    assert.match(await notice.textContent(),/后台已接收重试请求.*未返回排队数量/);
    assert.equal(await notice.getAttribute('data-error'),'false');
    await retryCard.getByText(/第 1 次重试.*本次成功 1/).waitFor();
    const fixed = await t.wait(async()=>{const b=await snap(h,retry.id);return b.lastExport?.count===2 && b;},'原编号重试及完整表格');
    assert.equal(await h.ui.evaluate(()=>window.testRetryRequests),1);
    assert.deepEqual(faults,[]);
    assert.equal(fixed.entries[0].attempt,part.entries[0].attempt+1);
    assert.equal(fixed.entries[1].downloadId,oldId);
    assert.deepEqual(fs.readFileSync(path.join(disk(fixed),'Bad-test.jpg')),jpeg);
    const completedSheet=xml(fixed,path.basename(fixed.lastExport.path));
    assert.match(completedSheet,/r="A2"[^>]*><is><t[^>]*>Bad-test/);
    assert.match(completedSheet,/r="B2"[^>]*><is><t[^>]*>Title 12/);
    const only = await h.rpc('START',{ids:[more[2].id],mode:'image_only'});
    const frame = await t.wait(async()=>{const b=await snap(h,only.id);return b.entries[0].status==='done' && b;},'iframe 仅图片');
    assert.deepEqual(fs.readdirSync(disk(frame)),['Frame.jpg']);
    await h.ui.locator('#batch-'+only.id).getByText('全部完成',{exact:true}).waitFor();
    await h.ui.locator('#batch-'+only.id).getByText('Excel：不生成（只下载图片）').waitFor();
    await h.ui.setViewportSize({width:390,height:840});
    assert.equal(await h.ui.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
    await h.ui.locator('#batch-'+only.id).getByText('各图片状态').click();
    await h.ui.locator('#batch-'+only.id).getByText(/Frame · 成功/).waitFor();
    // Close the browser during fetch, before any file is submitted.
    let finishFetch;
    holdFirst = new Promise(r=>{finishFetch=r;});
    releaseFirst = finishFetch;
    const beforeFetch=hits.get('/file/1.png');
    const interrupted=await h.rpc('START',{ids:[all[0].id],mode:'image_only'});
    await t.wait(async()=>hits.get('/file/1.png')>beforeFetch && (await snap(h,interrupted.id)).entries[0].status==='preparing','关闭前进入准备状态');
    await t.close(); finishFetch(); holdFirst = undefined;
    h=await t.launch();
    const recovered=await t.wait(async()=>{const b=await snap(h,interrupted.id);return b?.entries[0].status==='done' && b;},'重启后自动重新派发准备中的图片');
    assert.equal(recovered.entries[0].attempt,2);
    assert.deepEqual(fs.readdirSync(disk(recovered)),['Changed.jpg']);
    const p3=await h.context.newPage(); await p3.goto(base);
    await h.rpc('ENABLE',{enabled:false});
    await p3.locator('html:not(.click-image-extension-on)').waitFor({state:'attached'});
    await p3.locator('#over1').click();
    await p3.waitForURL(/\/(pointerup-redirect|redirect|detail\?id=1)(?:$|&)/);
    console.log('通过：暂停/重启/继续、准备中关闭恢复、HTML 不落盘、部分 Excel、失败重试、纯图片、iframe、关停后恢复网页导航。');
    console.log('测试文件目录：'+t.downloads);
  } finally { releaseFirst?.(); await t.close(); server.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});


