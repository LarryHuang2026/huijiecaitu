'use strict';
// Offline renderer benchmark; no marketplace traffic, downloads or real batch state.
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const {suite}=require('./browser-harness');

const executablePath=process.env.HUI_BROWSER || (process.platform==='darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'C:/Program Files/Google/Chrome/Application/chrome.exe');
process.env.HUI_BROWSER=executablePath;
const offline=['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND'];
const asset='https://img.kwcdn.com/product/open/benchmark.png';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Z5XcAAAAASUVORK5CYII=','base64');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sizes=[60,373,2200];
function checkBudget(label,metrics) {
  assert.ok(metrics.scriptMsPerSec<=160,label+'：脚本耗时超过 160 ms/s');
  assert.ok(metrics.taskMsPerSec<=400,label+'：主线程耗时超过 400 ms/s');
  assert.ok(metrics.longTasks<=8,label+'：采样窗内长任务超过 8 个');
  assert.ok(metrics.maxLongMs<=300,label+'：单个长任务超过 300 ms');
}
const image=width=>'<img aria-hidden="true" src="'+asset+'?imageView2/2/w/'+width+'/q/80/format/png">';
const card=(id,media=image(150)+image(500))=>{
  const title='Decorative canvas wall art '+id;
  return '<div data-tooltip="goodContainer-'+id+'"><article><section><div class="card-body"><div data-tooltip="goodName-'+id+'" data-tooltip-title="'+title+'"><a href="/art-g-'+id+'.html"><h3>'+title+'</h3></a></div><div class="goods-image-container-external" data-tooltip="goodsImage-'+id+'"><div class="goods-img-external">'+media+'</div></div><span class="card-ticker"></span></div></section></article></div>';
};
const makeBody=count=>'<!doctype html><meta charset="utf-8"><style>body{margin:0}.js-goods-list{display:grid;grid-template-columns:repeat(5,1fr)}h3{font-size:12px;margin:0}.card-body{display:flex;flex-direction:column;gap:2px}.card-ticker{min-height:12px}.js-goods-list article section{padding:1px;border:1px solid transparent}img{display:block;width:80px;height:80px}</style>'+
  '<div class="mainContent"><div class="_3wENoqiV"><section class="_95LNXRuN"><div class="js-goods-list">'+
  Array.from({length:count},(_,i)=>card(i+101)).join('')+'</div><button type="button" disabled>查看更多</button></section></div></div>';

async function setup(context,count) {
  const p=await context.newPage();
  await p.bringToFront();
  const url='https://www.temu.com/mall.html?mall_id='+count;
  const body=makeBody(count);
  await p.addInitScript(()=>{
    const reset=()=>({start:performance.now(),durations:[]});
    let data=reset();
    self.resetTasks=()=>{data=reset();};
    self.getTasks=()=>data.durations;
    new PerformanceObserver(list=>{
      for(const e of list.getEntries()) if(e.startTime>=data.start) data.durations.push(e.duration);
    }).observe({type:'longtask'});
  });
  await p.route('**/*',async route=>{
    const requestUrl=route.request().url();
    if(requestUrl===url) return route.fulfill({body,contentType:'text/html; charset=utf-8'});
    if(!requestUrl.startsWith(asset+'?')) return route.abort();
    const width=Number(requestUrl.match(/\/w\/(\d+)\//)?.[1]);
    if(width>=700) await sleep(50+(width-700)*35);
    return route.fulfill({body:png,contentType:'image/png'});
  });
  await p.goto(url,{waitUntil:'load'});
  assert.equal(await p.locator('img').first().evaluate(img=>img.naturalWidth),1);
  const cdp=await context.newCDPSession(p);
  await cdp.send('Performance.enable');
  return {p,cdp,url};
}
async function metrics(cdp) {
  return Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x=>[x.name,x.value]));
}
async function sample({p,cdp},ms=3200) {
  await p.evaluate(()=>resetTasks());
  const before=await metrics(cdp);
  const start=performance.now();
  await sleep(ms);
  const after=await metrics(cdp);
  const elapsed=performance.now()-start;
  const tasks=await p.evaluate(()=>getTasks());
  return {scriptMsPerSec:Math.round((after.ScriptDuration-before.ScriptDuration)*1e6/elapsed),
    taskMsPerSec:Math.round((after.TaskDuration-before.TaskDuration)*1e6/elapsed),
    layoutMsPerSec:Math.round((after.LayoutDuration-before.LayoutDuration)*1e6/elapsed),
    longTasks:tasks.length,maxLongMs:Math.max(0,...tasks),
    endHeapMiB:+(after.JSHeapUsedSize/1048576).toFixed(2)};
}
async function gcFootprint(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  await sleep(120);
  const {usedSize}=await cdp.send('Runtime.getHeapUsage');
  const {nodes}=await cdp.send('Memory.getDOMCounters');
  return {heapMiB:+(usedSize/1048576).toFixed(2),nodes};
}

(async()=>{
  const clean=await chromium.launch({executablePath,headless:false,args:offline});
  const t=suite({extraArgs:offline});
  try {
    const context=await clean.newContext();
    for(const count of sizes) {
      const page=await setup(context,count);
      console.log(JSON.stringify({count,mode:'no-extension',gc:await gcFootprint(page.cdp),samples:[await sample(page),await sample(page)]}));
      await page.p.close();
    }
    await clean.close();
    const h=await t.launch();
    // Stub only the worker response, to isolate the real content script and
    // disable production queueing and auto-pagination. Separate from E2E tests.
    await h.worker.evaluate(()=>{
      const command=shopCommand;
      globalThis.perf={scans:0,rows:0,track:false,events:[],background:0};
      shopCommand=(m,sender)=>{
        if(m.type==='LIST_SHOP_SCAN' && m.id==='offline-benchmark') {
          if(m.action==='background') {perf.background++; return {follow:false};}
          perf.scans++; perf.rows+=m.inputs.length;
          if(perf.track && (m.inputs.length || m.observed.length || m.issues.length)) {
            perf.events.push({rows:m.inputs.map(row=>[HuiList.product(row.pageUrl,'temu'),row.title]),observed:m.observed,issues:m.issues});
          }
          return {follow:true,action:'wait'};
        }
        return command(m,sender);
      };
    });
    for(const count of sizes) {
      const page=await setup(h.context,count);
      const {p,cdp,url}=page;
      const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(x=>x.url===url).id,url);
      const wake=(mode,epoch)=>h.worker.evaluate(async ({tabId,mode,epoch})=>{
        const loc=HuiShop.route((await chrome.tabs.get(tabId)).url);
        const job={id:'offline-benchmark',epoch,scope:loc.scope,page:loc.page};
        return chrome.tabs.sendMessage(tabId,{type:mode==='job'?'SHOP_WAKE_CURRENT':'SHOP_WAKE',version:HuiShop.version,[mode]:job},{frameId:0});
      },{tabId,mode,epoch});
      console.log(JSON.stringify({count,mode:'idle',gc:await gcFootprint(cdp),samples:[await sample(page),await sample(page)]}));
      await h.worker.evaluate(()=>{perf.scans=perf.rows=0;});
      await p.evaluate(()=>resetTasks());
      assert.equal(await wake('job',1),true);
      await t.wait(async()=>await h.worker.evaluate(()=>perf.rows)>=count,'已扫描商品',6500);
      const startupTasks=await p.evaluate(()=>getTasks());
      const running=await sample(page,6400);
      checkBudget(count+' 张卡片的持续扫描',running);
      await wake('stop',1);
      const counters=await h.worker.evaluate(()=>({scans:perf.scans,rows:perf.rows}));
      assert.equal(counters.rows,count,'定期核验不能重复上报未修改的商品');
      console.log(JSON.stringify({count,mode:'scan',startupTasks,sample:running,counters}));
      await sleep(500);
      const paused=await sample(page);
      assert.equal(await h.worker.evaluate(()=>perf.scans),counters.scans);
      const gc=[await gcFootprint(cdp)];
      for(let epoch=2;epoch<=4;epoch++) {
        await wake('job',epoch);
        await sleep(1150);
        await wake('stop',epoch);
        await sleep(450);
        gc.push(await gcFootprint(cdp));
      }
      const before=gc.at(-1);
      // An SPA can remove the list while the task is paused. Sample before and
      // after removal and compare with a fresh document that has never scanned.
      await p.evaluate(()=>{document.querySelector('.js-goods-list').remove();});
      const removed=await gcFootprint(cdp);
      await p.reload({waitUntil:'load'});
      await p.waitForTimeout(350);
      await p.evaluate(()=>{document.querySelector('.js-goods-list').remove();});
      const removedWithoutPin=await gcFootprint(cdp);
      assert.ok(removed.nodes<=removedWithoutPin.nodes+25 && removed.nodes<before.nodes/2,
        '暂停时，已脱离页面的整个旧商品区应可回收');
      console.log(JSON.stringify({count,mode:'paused',sample:paused,gc,domRemoval:{before,removed,removedWithoutPin}}));
      await p.close();
    }
    const {p,url,cdp}=await setup(h.context,2200);
    await p.evaluate(()=>{
      const banner=document.createElement('aside');
      banner.innerHTML='<button>Promotions</button><span></span>';
      document.body.prepend(banner);
      let frame=0;
      const tickers=[...document.querySelectorAll('.card-ticker')].slice(0,30);
      const churn=()=>{
        banner.style.opacity=String((++frame%100)/100);
        banner.lastChild.textContent='Countdown '+frame;
        const ticker=tickers[frame%tickers.length];
        ticker.textContent='Countdown '+frame;
        ticker.classList.toggle('flash-current-price');
        ticker.closest('[data-tooltip^="goodContainer-"]').classList.toggle('hover-card');
        document.body.classList.toggle('toolbar-sticky');
        document.querySelector('.mainContent').classList.toggle('shop-toolbar-open');
        banner.firstChild.setAttribute('aria-label','Promotion '+frame);
        requestAnimationFrame(churn);
      };
      requestAnimationFrame(churn);
    });
    const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(x=>x.url===url).id,url);
    await h.worker.evaluate(async tabId=>{
      Object.assign(perf,{rows:0,track:false,events:[]});
      const loc=HuiShop.route((await chrome.tabs.get(tabId)).url);
      await chrome.tabs.sendMessage(tabId,{type:'SHOP_WAKE_CURRENT',version:HuiShop.version,job:{id:'offline-benchmark',epoch:5,scope:loc.scope,page:loc.page}},{frameId:0});
    },tabId);
    await t.wait(async()=>await h.worker.evaluate(()=>perf.rows)===2200,'大列表首次读取 2200 张');
    await h.worker.evaluate(()=>{perf.track=true;});
    await p.evaluate(html=>document.querySelector('.js-goods-list').insertAdjacentHTML('beforeend',html),card(2301)+card(2302,''));
    await t.wait(async()=>await h.worker.evaluate(()=>perf.events.some(x=>x.issues.some(([key,issue])=>key==='temu:2302'&&issue==='waitingImage'))),'追加商品并登记缺图');
    await p.evaluate(html=>{
      document.querySelector('[data-tooltip="goodName-101"]').setAttribute('data-tooltip-title','Updated title');
      document.querySelector('[data-tooltip="goodsImage-2302"] .goods-img-external').innerHTML=html;
    },image(500));
    await t.wait(async()=>await h.worker.evaluate(()=>perf.events.some(x=>x.rows.some(([id])=>id==='2302'))),'延迟主图修复后上报');
    const events=await h.worker.evaluate(()=>perf.events);
    assert.deepEqual(events.flatMap(x=>x.observed),['temu:2301','temu:2302']);
    assert.deepEqual(events.flatMap(x=>x.rows),[['2301','Decorative canvas wall art 2301'],['101','Updated title'],['2302','Decorative canvas wall art 2302']]);
    const loadBurst=p.evaluate(images=>{
      for(const [index,html] of images.entries()) {
        const host=document.querySelectorAll('.goods-img-external')[index];
        host.insertAdjacentHTML('beforeend',html);
      }
    },Array.from({length:30},(_,index)=>image(700+index)));
    const [loaded]=await Promise.all([sample({p,cdp},4200),loadBurst]);
    checkBudget('分批加载图片并更新卡片',loaded);
    // The automated browser may report every tab as visible even after
    // bringToFront(). Drive only the visibility input in the real script's
    // isolated world; this does not verify native tab switching.
    const setHidden=hidden=>h.worker.evaluate(async ({tabId,hidden})=>{
      await chrome.scripting.executeScript({target:{tabId},func:hidden=>{
        Object.defineProperties(document,{
          hidden:{value:hidden,configurable:true},
          visibilityState:{value:hidden?'hidden':'visible',configurable:true}
        });
        document.dispatchEvent(new Event('visibilitychange'));
      },args:[hidden]});
    },{tabId,hidden});
    const backgroundBefore=await h.worker.evaluate(()=>perf.background);
    await setHidden(true);
    await t.wait(async()=>await h.worker.evaluate(()=>perf.background)>backgroundBefore,'后台标签主动上报暂停');
    const scanCounters=()=>h.worker.evaluate(()=>({scans:perf.scans,rows:perf.rows,background:perf.background}));
    const stopped=await scanCounters();
    await sleep(1500);
    assert.equal(stopped.background,backgroundBefore+1);
    assert.deepEqual(await scanCounters(),stopped,'后台暂停后不重复上报或扫描');
    await setHidden(false);
    await p.evaluate(html=>document.querySelector('.js-goods-list').insertAdjacentHTML('beforeend',html),card(2303));
    await sleep(1800);
    assert.deepEqual(await scanCounters(),stopped,'重新可见不应自行重启已暂停的任务');
    console.log(JSON.stringify({scenario:'延迟图片加载与卡片更新',sample:loaded}));
    await p.close();
  } finally {await clean.close(); await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

