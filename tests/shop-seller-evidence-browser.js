const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const cdn='https://img.kwcdn.com/product/open/';
const card=(id,seller='',media='<img src="'+cdn+id+'.jpg">')=>
  '<article data-tooltip="goodContainer-'+id+'"><div data-tooltip="goodName-'+id+'" data-tooltip-title="Art '+id+'"><a href="/art-g-'+id+'.html'+(seller?'?mall_id='+seller:'')+'"><h3>Art '+id+'</h3></a></div><div class="goods-image-container-external" data-tooltip="goodsImage-'+id+'"><div class="goods-img-external">'+media+'</div></div></article>';
const css='<!doctype html><meta charset="utf-8"><style>img{display:block;width:80px;height:80px}#more{height:30px}</style>';
const grid=body=>'<div class="js-goods-list" id="grid">'+body+'</div>';
const old=css+'<main class="mainContent"><div class="_3wENoqiV"><section class="_95LNXRuN">'+grid(card(1)+card(2,'',''))+'</section></div></main>';
function newPage(seller,mode) {
  const more='<div><div><div><div data-role="load-more" id="more">查看更多商品</div></div></div></div>';
  const first=card(1,mode==='weak'?'':seller)+card(2,mode==='foreign'?999:seller,
    '<picture><source srcset="'+cdn+'2.jpg"><img src="'+cdn+'2.jpg"></picture>');
  return css+'<main class="mainContent"><div class="rotated"><section>'+grid(first)+more+'</section>'+
    (mode==='ambiguous'?'<div class="js-goods-list">'+card(8,seller)+card(9,seller)+'</div>':'')+
    '</div><aside class="recommendations">'+card(99)+'<button id="other">查看更多</button></aside></main>'+
    '<script>window.presses=0;window.decoy=0;document.querySelector("#other").onclick=()=>decoy++;'+
    'document.querySelector("#more").onclick=()=>{presses++;document.querySelector("#grid").insertAdjacentHTML("beforeend",'+JSON.stringify(card(3,seller))+');'+
    'document.querySelector("#more").closest("section").lastElementChild.outerHTML='+JSON.stringify('<p data-testid="end-of-list">End</p>')+';};</script>';
}

(async()=>{
  const t=suite({extraArgs:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const h=await t.launch();
    async function open(i,mode) {
      const url='https://www.temu.com/mall.html?mall_id='+i;
      const p=await h.context.newPage();
      let body=old;
      await p.route('**/*',r=>r.request().url()===url?r.fulfill({contentType:'text/html',body}):
        r.request().url().startsWith(cdn)?r.fulfill({contentType:'image/jpeg',body:jpg}):r.abort());
      await p.goto(url);
      const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,url);
      const id=(await h.rpc('LIST_SHOP_START',{tabId})).id;
      const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
      const wait=(label,check)=>t.wait(async()=>{const b=await get();return check(b)&&b;},label,25000);
      await wait('已收录一个商品并记下缺图',b=>b.entries.length===1 && b.flow.shop.coverage?.pending.includes('temu:2'));
      await h.rpc('LIST_PAUSE',{id});
      const before=await get();
      const probe=async()=>(await h.rpc('LIST_SHOP_PROBE',{id,tabId})).probe;
      const report=await probe();
      assert.equal(report.currentIssues.counts.waitingImage,1);
      assert.deepEqual(report.batchPending,{counts:{waitingImage:1},unidentified:false});
      body=newPage(i,mode);
      await p.reload();
      return {p,id,tabId,before,get,wait,probe};
    }
    for(const [id,mode,verdict] of [[801,'match','seller-evidence'],[802,'weak','missing'],[803,'foreign','conflict'],[804,'ambiguous','ambiguous']]) {
      const item=await open(id,mode);
      const raw=await item.probe();
      assert.equal(raw.area,verdict);
      assert.equal(raw.previous,false);
      assert.doesNotMatch(JSON.stringify(raw),/temu:2|https:|Art 2/);
      assert.deepEqual(await item.p.evaluate(()=>[presses,decoy]),[0,0]);
      await h.rpc('LIST_SHOP_RESUME',{id:item.id,tabId:item.tabId});
      if(mode==='match') {
        const done=await item.wait('新文档核对同店，修复已验证的缺项并结算',b=>b.flow.shop.reachedEnd);
        assert.equal(done.folder,item.before.folder);
        assert.equal(done.entries[0].id,item.before.entries[0].id);
        assert.deepEqual(done.entries.map(e=>[e.key,e.number,e.title]),[['temu:1','1hd-00001','Art 1'],['temu:2','1hd-00002','Art 2'],['temu:3','1hd-00003','Art 3']]);
        assert.deepEqual(await item.p.evaluate(()=>[presses,decoy]),[1,0]);
      } else {
        const b=await item.wait('缺少唯一同店商品区证据，不翻页',b=>b.flow.shop.scan?.areaHint===verdict);
        assert.deepEqual(b.entries.map(e=>e.key),['temu:1']);
        assert.deepEqual(b.flow.shop.coverage.pending,['temu:2']);
        assert.notEqual(b.flow.shop.reachedEnd,true);
        assert.deepEqual(await item.p.evaluate(()=>[presses,decoy]),[0,0]);
        await h.rpc('LIST_PAUSE',{id:item.id});
      }
      await item.p.close();
    }
    console.log('通过：Temu 刷新后凭明确同店证据恢复，识别 picture 主图、窄范围加载更多；不足证据、外店和歧义不续采。');
  } finally {await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
