const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { suite } = require('./browser-harness');

const jpg = fs.readFileSync(path.join(__dirname, 'test.jpg'));
const server = http.createServer((req,res) => {
  if (req.url === '/art.jpg') { res.setHeader('Content-Type','image/jpeg'); return res.end(jpg); }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if (req.url.startsWith('/hui-list')) return res.end('<div data-hui-shop-grid><article data-product-id="7"><a data-role="product-image" href="/hui-product?id=7"><img src="/art.jpg" width="120" height="100"></a><h2 data-product-title>Sample Product</h2></article></div>');
  res.end('<title>普通网页</title>');
});

// Chrome's toolbar popup is a separate DevTools target, not a Playwright tab.
async function connectPopup(cdp,targetId) {
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:false});
  let sequence=0;
  async function evaluate(fn,arg) {
    const id=++sequence;
    let timer, listener;
    const reply=new Promise((resolve,reject)=>{
      listener=event=>{
        if(event.sessionId!==sessionId) return;
        const message=JSON.parse(event.message);
        if(message.id===id) resolve(message);
      };
      cdp.on('Target.receivedMessageFromTarget',listener);
      timer=setTimeout(()=>reject(Error('原生弹窗 DevTools 响应超时')),5000);
    });
    try {
      const [,message]=await Promise.all([cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method:'Runtime.evaluate',params:{
        expression:'('+fn.toString()+')('+JSON.stringify(arg)+')',returnByValue:true,awaitPromise:true
      }})}),reply]);
      if(message.error||message.result?.exceptionDetails) throw Error(JSON.stringify(message.error||message.result.exceptionDetails));
      return message.result.result.value;
    } finally { clearTimeout(timer); cdp.off('Target.receivedMessageFromTarget',listener); }
  }
  return { evaluate, close:()=>cdp.send('Target.closeTarget',{targetId}) };
}

function layout() {
  const box = document.querySelector('main');
  const ids = ['.capture-control','#quiet-downloads','#shop-start','#list-open','a[href="manager.html#collection"]',
    '#download-progress','.popup-footer a[href="manager.html#diagnostics"]'];
  if(!document.querySelector('#list-pause').hidden) ids.push('#list-pause');
  if(!document.querySelector('#list-actions').hidden) ids.push('#list-stop');
  const rects=ids.map(s=>document.querySelector(s).getBoundingClientRect());
  return {width:innerWidth,height:innerHeight,noHorizontalOverflow:document.documentElement.scrollWidth===document.documentElement.clientWidth,
    // Chrome rounds the native popup viewport to integer CSS pixels. Require
    // the controls (including the footer links) to fit, not the footer border.
    everythingFits:rects.every(r=>r.top>=0&&r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight),
    mainFits:box.scrollHeight===box.clientHeight, contentHeight:box.scrollHeight, visibleHeight:box.clientHeight,
    bounds:Object.fromEntries(ids.map((s,i)=>[s,[rects[i].top,rects[i].bottom]]))};
}

(async()=>{
  const t=suite();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const h=await t.launch(), cdp=await h.context.browser().newBrowserCDPSession();
    const base='http://127.0.0.1:'+server.address().port;
    const source=await h.context.newPage();
    const native=async(page=source)=>{
      await page.bringToFront();
      await t.wait(()=>h.worker.evaluate(()=>chrome.action.openPopup()).then(()=>true,()=>false),'浏览器显示工具栏弹窗',5000);
      const target=await t.wait(async()=> (await cdp.send('Target.getTargets')).targetInfos.find(x=>x.url===h.ext+'/popup.html'),'打开真实工具栏弹窗');
      return connectPopup(cdp,target.targetId);
    };
    const read=async p=>p.evaluate(()=>({hint:document.querySelector('#shop-hint').textContent, disabled:document.querySelector('#shop-start').disabled,
      progress:document.querySelector('#list-status').textContent,error:document.querySelector('#switch-error').hidden?'':document.querySelector('#switch-error').textContent}));
    const click=async(p,id)=>p.evaluate(selector=>{document.querySelector(selector).click();},id);

    await source.goto(base);
    let popup=await native();
    assert.deepEqual(await h.worker.evaluate(()=>[chrome.runtime.getManifest().name,chrome.runtime.getManifest().action.default_title]),['绘界采图','绘界采图']);
    assert.deepEqual(await popup.evaluate(()=>[document.title,document.querySelector('h1').textContent]),['绘界采图','绘界采图']);
    await t.wait(async()=> (await read(popup)).hint.includes('未识别'),'普通网页显示整店入口禁用原因');
    assert.equal((await read(popup)).disabled,true);
    const plain=await t.wait(async()=>{const r=await popup.evaluate(layout);return r.width>=340&&r.everythingFits&&r.mainFits&&r;},'无任务弹窗首屏完整');
    assert.ok(plain.height<=360);
    await popup.close();
    const alreadyOpen=await h.context.newPage();
    await alreadyOpen.goto(base);
    popup=await native();
    const captureReady=page=>page.evaluate(()=>document.documentElement.classList.contains('click-image-extension-on'));
    assert.equal(await captureReady(alreadyOpen),false);
    await click(popup,'#enabled');
    await t.wait(async()=>await captureReady(alreadyOpen) && await captureReady(source),'开启收藏后，两个已打开的标签可点图');
    await click(popup,'#enabled');
    await t.wait(async()=>!await captureReady(alreadyOpen) && !await captureReady(source),'关闭收藏后，两个标签同步退出收藏');
    await alreadyOpen.close();
    await popup.close();

    const shop='https://www.temu.com/mall.html?mall_id=123456789012345';
    const collection=shop+'&_bg_fs=1&sticky_type=3&scene_source=hniast&_x_sessn_id=test&refer_page_name=collect&refer_page_id=test&refer_page_sn=10033';
    const filtered=collection+'&filter_items=1%3A1';
    const denied='https://www.temu.com/bgn_no_access.html?_x_sessn_id=synthetic&refer_page_name=mall';
    await h.context.route('https://www.temu.com/bgn_no_access.html?*',route=>route.fulfill({contentType:'text/html',body:'<title>Unavailable</title>'}));
    await h.context.route('https://www.temu.com/mall.html?*',route=>route.fulfill({contentType:'text/html',body:route.request().url()===shop?'<title>Shop fixture</title>':'<title>Filtered shop</title>'}));
    await source.goto(collection);
    popup=await native();
    await t.wait(async()=> !(await read(popup)).disabled,'Temu 收藏入口可启动');
    await popup.close();
    await source.goto(filtered);
    popup=await native();
    await t.wait(async()=> !(await read(popup)).disabled && (await read(popup)).hint.includes('自动打开本店首页'),'Temu 筛选店铺可一键启动');
    await click(popup,'#shop-start').catch(e=>{if(!/closed|target/i.test(e.message)) throw e;});
    await source.waitForURL(shop);
    const auto=await t.wait(async()=> (await h.rpc('GET')).state.batches.find(b=>b.flow?.shop?.storeId==='123456789012345' && !b.flow.shop.opening),'同标签已到首页');
    assert.deepEqual(auto.entries,[]);
    await h.rpc('LIST_PAUSE',{id:auto.id});
    const temuTab=auto.flow.tabId;
    const second=await h.context.newPage(); await second.goto(shop);
    popup=await native(second);
    await t.wait(async()=> (await read(popup)).progress.includes('整店 · 已暂停'),'新标签显示唯一同店暂停批次');
    assert.deepEqual(await popup.evaluate(()=>({canControl:!document.querySelector('#list-actions').hidden,
      direct:document.querySelector('#download-progress').hash})),{canControl:false,direct:'#batch-'+auto.id});
    assert.equal((await read(popup)).disabled,true);
    await popup.close(); await second.close();
    await source.goto(filtered);
    await h.ui.goto(h.ext+'/manager.html?source='+temuTab+'#batch-'+auto.id);
    await h.ui.locator('#batch-'+auto.id+' [data-key="resume"]').click();
    await source.waitForURL(shop);
    const resumed=await t.wait(async()=> (await h.rpc('GET')).state.batches.find(b=>b.id===auto.id && b.flow.shop.epoch!==auto.flow.shop.epoch && !b.flow.shop.opening),'Temu 筛选分享地址回到原批次首页');
    assert.equal(resumed.folder,auto.folder);
    assert.equal(resumed.flow.tabId,temuTab);
    assert.deepEqual(resumed.entries,[]);
    await popup.close().catch(()=>{});
    await source.goto(denied);
    // A gate page is a wait state now; trigger the watchdog instead of waiting
    // for the 90 s silence window.
    await h.worker.evaluate(async id=>{
      await transaction(s=>{
        s.editBatch(findBatch(s,id)).flow.shop.lastSignal=Date.now()-HuiShop.maxSilence-1000;
        shopHeartbeats.delete(id);
        return changed();
      });
      await expireShops();
    },auto.id);
    const deniedBatch=await t.wait(async()=> (await h.rpc('GET')).state.batches.find(b=>b.id===auto.id && b.flow.state==='running' && /验证|限制访问/.test(b.flow.reason||'')),'Temu 限制访问时进入等待');
    assert.equal(deniedBatch.paused,false);
    assert.equal(deniedBatch.folder,resumed.folder);
    assert.equal(deniedBatch.flow.shop.pageUrl,shop);
    assert.notEqual(deniedBatch.flow.shop.reachedEnd,true);
    await assert.rejects(h.rpc('LIST_SHOP_START',{tabId:temuTab}),/验证|限制访问/);
    await assert.rejects(h.rpc('LIST_PREVIEW',{tabId:temuTab}),/验证|限制访问/);
    await assert.rejects(h.rpc('LIST_SHOP_RESUME',{id:auto.id,tabId:temuTab}),/未暂停|已结算/);
    popup=await native();
    await t.wait(async()=> (await read(popup)).hint.includes('限制访问'),'原生弹窗明确显示访问受限');
    assert.equal((await read(popup)).disabled,true);
    await popup.close();
    await h.rpc('LIST_STOP',{id:auto.id});

    await source.goto(base+'/hui-list?mall_id=86');
    const tabId=await h.ui.evaluate(async(url)=>(await chrome.tabs.query({})).find(t=>t.url===url).id,source.url());
    popup=await native();
    await t.wait(async()=>!(await read(popup)).disabled,'店铺入口可点击');
    assert.equal((await read(popup)).hint,'自动翻页 · 主图 + 标题');
    await click(popup,'#shop-start');
    await t.wait(async()=> (await read(popup)).progress.includes('已保存 1 张'),'原生弹窗实时显示已保存张数');
    assert.equal((await read(popup)).error,'');
    const running=await popup.evaluate(layout);
    assert.ok(running.everythingFits&&running.mainFits&&running.noHorizontalOverflow,JSON.stringify(running));
    await click(popup,'#list-pause');
    await t.wait(async()=> (await read(popup)).progress.includes('已暂停'),'在弹窗暂停任务');
    const paused=await popup.evaluate(layout);
    assert.ok(paused.everythingFits&&paused.mainFits&&paused.noHorizontalOverflow,JSON.stringify(paused));
    assert.equal(await popup.evaluate(()=>document.querySelector('#list-stop').getClientRects().length),1);
    await click(popup,'#list-stop');
    await t.wait(async()=> (await read(popup)).progress.includes('已停止收录'),'暂停后仍可在弹窗结算');
    const stopped=await popup.evaluate(layout);
    assert.ok(stopped.everythingFits&&stopped.mainFits&&stopped.noHorizontalOverflow,JSON.stringify(stopped));
    const batch=await t.wait(async()=> (await h.rpc('GET')).state.batches.find(b=>b.flow?.tabId===tabId&&b.lastExport?.count===1),'结算实际生成标题表');
    assert.deepEqual(fs.readdirSync(path.join(t.downloads,'绘界采图',batch.folder)).sort(),['1hd-00001.jpg','图片标题.xlsx'].sort());
    await popup.close();

    popup=await native();
    const preview=h.context.waitForEvent('page');
    await click(popup,'#list-open').catch(e=>{if(!/closed|target/i.test(e.message)) throw e;});
    const manager=await preview;
    await manager.waitForURL(h.ext+'/manager.html?source='+tabId+'#list-setup');
    assert.equal(await manager.title(),'批量管理 · 绘界采图');
    assert.equal(await manager.getByRole('heading',{level:1}).textContent(),'绘界采图');
    await manager.getByText('Sample Product',{exact:true}).waitFor();

    const narrow=await h.context.newPage();
    await narrow.setViewportSize({width:280,height:240});
    await narrow.goto(h.ext+'/popup.html');
    await narrow.getByRole('switch',{name:'点图收藏'}).focus();
    await narrow.keyboard.press('Space');
    await narrow.getByText('已开启',{exact:true}).waitFor();
    assert.equal((await narrow.evaluate(layout)).noHorizontalOverflow,true);
    assert.equal(await narrow.getByRole('link',{name:'诊断日志'}).evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight),true);
    const diagnostics=narrow.waitForEvent('popup');
    await narrow.getByRole('link',{name:'诊断日志'}).click();
    const details=await diagnostics;
    await details.waitForURL(h.ext+'/manager.html#diagnostics');
    assert.equal(await details.locator('#diagnostics-details').evaluate(e=>e.open),true);
    console.log('通过：真实工具栏弹窗普通 '+plain.width+'×'+plain.height+'、下载中 '+running.width+'×'+running.height+'；整店启动、暂停/结算、同目录图片与 Excel；预览保留来源标签；280×240 视口无横向裁切、键盘开关与诊断入口。');
  } finally { await t.close(); server.closeAllConnections(); server.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
