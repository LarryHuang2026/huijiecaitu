const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const css='<meta charset="utf-8"><style>img{display:block;width:80px;height:80px}.spacer{height:1500px}</style>';
const testCases=[
  {
    kind:'temu', url:'https://www.temu.com/mall.html?mall_id=101', cdn:'https://img.kwcdn.com/product/open/',
    key:n=>String(n),
    card(n,title,ad='') {
      return '<div data-tooltip="goodContainer-'+n+'"><div data-tooltip="goodName-'+n+'" data-tooltip-title="'+title+'"><a href="/art-g-'+n+'.html"><h3>'+title+'</h3></a></div><div class="goods-image-container-external" data-tooltip="goodsImage-'+n+'">'+(ad?'<div class="_2QlTgZaA">Sponsored</div>':'')+'<div class="goods-img-external"><img aria-hidden="true" src="'+this.cdn+n+'.jpg"></div></div></div>';
    },
    grid(cards,controls) {return '<div class="mainContent"><div class="_3wENoqiV"><section class="_95LNXRuN"><div class="js-goods-list">'+cards+'</div>'+controls+'</section></div></div>';},
    controls(url) {return url?'<a rel="next" href="'+url+'">Next</a>':'<p data-testid="end-of-list">No more items</p>';}
  },
  ...['com','ca'].map(region=>({
    kind:'amazon',url:'https://www.amazon.'+region+'/s?me=A1SHOP123&i=merchant-items',cdn:'https://m.media-amazon.com/images/I/',
    key:n=>'A'+String(n).padStart(9,'0'),
    card(n,title,ad='') {
      const id=this.key(n);
      return '<div data-component-type="s-search-result" data-asin="'+id+'" '+(ad?'data-sponsored="true"':'')+'><div class="s-product-image-container"><a href="/dp/'+id+'"><img class="s-image" src="'+this.cdn+n+'.jpg"></a></div><h2>'+title+'</h2></div>';
    },
    grid(cards,controls) {return '<div id="search"><div class="s-main-slot">'+cards+'</div><div class="s-pagination-strip">'+controls+'</div></div>';},
    controls(url) {return url?'<a class="s-pagination-next" href="'+url+'">Next</a>':'<span class="s-pagination-next s-pagination-disabled">Next</span>';}
  }))
];

(async()=>{
  // No actual requests to marketplaces or CDNs: page requests are routed, other
  // fetches fail DNS. This suite verifies the platform adapters, not delivery.
  const t=suite({extraArgs:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const h=await t.launch();
    const rendered=await Promise.all(testCases.map(async (site,index)=>{
      const next=site.url+'&page=2', p=await h.context.newPage();
      const grid=(cards,controls)=>css+site.grid(cards,controls)+site.card(99,'Outside seller grid')+'<img src="'+site.cdn+'logo.jpg">';
      const link=site.controls(next.replaceAll('&','&amp;'));
      const decoy='<button class="decoy" type="button">查看更多</button>';
      const contents=site.card(1,'First')+site.card(1,'First')+site.card(13,'Sponsored',true)+'<div class="spacer"></div>';
      let first=grid(contents,link);
      if(site.kind==='temu') {
        const action='<div id="list-action"><span><button id="more" type="button">查看更多</button></span></div>';
        // The only real control sits in the action row immediately after the
        // storefront list wrapper; none of these same-label decoys is relevant.
        const cards=contents.replace('</h3></a>', '</h3></a>'+decoy);
        first=grid(cards,'<div data-ad>'+decoy+'</div><aside class="recommendations">'+decoy+'</aside><button id="second-action">加载更多</button>')
          .replace('</section></div>','</section>'+action+'<aside>'+decoy+'</aside></div>')+
          '<script>window.presses=0;for(const b of document.querySelectorAll(".decoy,#second-action")) b.onclick=()=>document.body.replaceChildren();'+
          'document.querySelector("#more").onclick=()=>{presses++;const action=document.querySelector("#list-action");'+
          'document.querySelector("._95LNXRuN").insertAdjacentHTML("beforeend",'+JSON.stringify(link)+');action.remove();};</script>';
      }
      let second=grid(site.card(1,'First')+site.card(2,'')+site.card(3,'Last'),site.controls());
      const third=site.url+'&page=3', fourth=site.url+'&page=4';
      let thirdBody, fourthBody;
      if(site.kind==='temu') {
        // Real browser DOM variants: a named grid inside new wrappers,
        // followed by a pagination nav outside the immediate wrapper.
        const nav=(contents)=>'<nav aria-label="分页">'+contents+'</nav>';
        second=css+'<section data-role="store-products"><div><div><div data-role="store-product-list">'+site.card(1,'First')+site.card(2,'')+
          '</div></div></div>'+nav('<a href="'+third+'" aria-label="下一页">›</a>')+'<aside class="recommendations">'+site.card(99,'Decoy')+decoy+'</aside></section>';
        // Next route has no named grid; there is an adjacent page number and
        // a deliberately unsafe, explicitly marked control until removed.
        thirdBody=css+'<section data-role="store-products"><div><div>'+site.card(2,'')+site.card(3,'Last')+'</div>'+nav(
          '<span aria-current="page">3</span><a href="'+fourth+'">4</a><a id="unsafe" rel="nofollow next" href="/mall.html?mall_id=102&amp;page=4">Next</a>')+'</div><div id="other-grid">'+site.card(97,'Unknown scope')+site.card(98,'Unknown scope')+'</div></section>';
        fourthBody=grid(site.card(3,'Last'),site.controls());
      }
      const visited=[];
      await p.route('**/*',async r=>{
        const url=r.request().url();
        const bodies=new Map([[site.url,first],[next,second],...(thirdBody?[[third,thirdBody],[fourth,fourthBody]]:[])]);
        if(bodies.has(url)) {visited.push(url); return r.fulfill({contentType:'text/html',body:bodies.get(url)});}
        if(url.startsWith(site.cdn)) return r.fulfill({contentType:'image/jpeg',body:jpg});
        return r.abort();
      });
      await p.goto(site.url);
      const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());
      const key=site.kind+':'+site.key(1);
      await h.rpc('LIST_COLLECT',{tabId,link:site.url,keys:[key]});
      assert.ok((await h.rpc('GET')).state.items.some(e=>e.key===key));
      const id=(await h.rpc('LIST_SHOP_START',{tabId,options:{prefix:'T'+index+'-',start:1,digits:2}})).id;
      if(site.kind==='temu') {
        await t.wait(async()=>{
          const item=(await h.rpc('GET')).state.batches.find(b=>b.id===id);
          return item.flow.shop.scan?.controlHint==='ambiguous' && item.flow.shop.scan.bottom;
        },'两个候选同时出现，不自动选择');
        assert.equal(await p.evaluate(()=>presses),0);
        await p.locator('#second-action').evaluate(n=>n.remove());
        await t.wait(async()=>{
          const b=(await h.rpc('GET')).state.batches.find(b=>b.id===id);
          return b.flow.shop.page==='page=3' && b.flow.shop.scan?.areaHint==='ambiguous' && b.flow.shop.scan.controlHint==='unscoped';
        // 0.6.29 gives a clicked "加载更多" up to 30 seconds before following
        // an explicit next-page link, so this synthetic transition can exceed
        // the default 25-second wait.
        },'多个候选商品区时只报告看到控件，不翻页',40000);
        assert.equal(p.url(),third);
        await p.locator('#other-grid').evaluate(n=>n.remove());
        await t.wait(async()=>{
          const b=(await h.rpc('GET')).state.batches.find(b=>b.id===id);
          return b.flow.shop.page==='page=3' && b.flow.shop.scan?.areaHint==='structure' && b.flow.shop.scan.controlHint==='unsafe-next';
        },'结构回退；拒绝外店下一页，不以页码绕过');
        assert.equal(p.url(),third);
        await p.locator('#unsafe').evaluate(n=>n.remove());
      }
      const b=await t.wait(async()=>{
        const item=(await h.rpc('GET')).state.batches.find(b=>b.id===id);
        return item.flow.state!=='running' && item;
      },site.url+' scans to its declared end');
      assert.equal(b.flow.shop.reachedEnd,true,b.flow.reason);
      assert.deepEqual(visited,site.kind==='temu'?[site.url,next,third,fourth]:[site.url,next]);
      assert.deepEqual(b.flow.shop.finishedPages,site.kind==='temu'?['first','page=2','page=3','page=4']:['first','page=2']);
      assert.deepEqual(b.entries.map(e=>[e.key,e.number,e.title]),[1,2,3].map((n,i)=>[site.kind+':'+site.key(n),'T'+index+'-0'+n,['First','','Last'][i]]));
      return site.url;
    }));
    assert.deepEqual((await h.rpc('GET')).state.items.map(e=>e.key).sort(),['amazon:A000000001','temu:1']);
    console.log('平台离线模拟通过：Temu、Amazon 美国与加拿大；覆盖嵌套商品区、结构回退、范围歧义、查看更多、语义下一页与相邻页码；不跟随外店链接，不收广告、Logo 或范围不明的商品。共 '+rendered.length+' 个入口。');
  } finally {await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
