const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../list-core');
const temu = 'https://www.temu.com/mall.html?mall_id=1';
const amazon = 'https://www.amazon.ca/s?k=wall-art';

test('list options only retain numbering and ignore legacy size and orientation settings',()=>{
  const opts={prefix:'WA-',start:1,digits:4};
  assert.deepEqual(L.options(opts),opts);
  assert.deepEqual(L.options({...opts,minEdge:1200,orientation:'portrait'}),opts);
});

test('only explicit pagination shares scope; another seller, filter or site does not',()=>{
  assert.equal(L.route(temu).scope,L.route(temu+'&page=2').scope);
  assert.notEqual(L.route(temu).scope,L.route(temu.replace('=1','=2')).scope);
  assert.notEqual(L.route(temu).scope,L.route(temu+'&sort=popular').scope);
  assert.notEqual(L.route(amazon).scope,L.route(amazon.replace('.ca','.com')).scope);
  assert.equal(L.route('https://www.pexels.com/search/art/'),null);
  assert.equal(L.route('https://www.temu.com/bgn_no_access.html'),null);
  assert.equal(L.route('https://www.amazon.com/checkpoint/continue'),null);
});

test('Temu access denial is recognized from the host and path, not a query value',()=>{
  const denied='https://www.temu.com/bgn_no_access.html';
  for(const link of [denied,denied+'?_x_sessn_id=example&refer_page_name=mall',denied+'?mall_id=1',denied.replace('/bgn','/us/bgn')]) {
    assert.equal(L.temuAccessDenied(link),true);
    assert.equal(L.route(link),null);
  }
  for(const link of [undefined,temu,temu+'&ref=/bgn_no_access.html',denied.replace('temu.com','temu.com.evil.test'),denied.replace('.html','Xhtml')]) assert.equal(L.temuAccessDenied(link),false);
});

test('verification and checkpoint pages are recognized as access gates',()=>{
  for(const link of [
    'https://www.temu.com/bgn_verification.html?_x_sessn_id=x&verifyCode=1',
    'https://www.temu.com/us/login.html',
    'https://www.temu.com/checkpoint/continue',
    'https://www.amazon.com/checkpoint/continue?returnTo=%2Fs%3Fme%3DA1'
  ]) assert.equal(L.accessGate(link),true,link);
  for(const link of [undefined,'https://www.temu.com/mall.html?mall_id=1','https://www.temu.com/bgn_verification.html.evil.test','https://www.amazon.com/dp/B000000000'])
    assert.equal(L.accessGate(link),false,String(link));
});

test('strict rows only accept matching product site, adapter revision and asset paths',()=>{
  const good='https://img.kwcdn.com/product/fancy/real.jpg';
  const base={productRevision:L.revision,pageUrl:'https://www.temu.com/art-g-111.html',title:'Wall art',preview:good};
  const noise=['https://img.kwcdn.com/product/fancy/shop-logo.jpg','https://img.kwcdn.com/img/other.jpg','https://evil.test/product/fancy/image.jpg'];
  assert.deepEqual(L.rows([{...base,candidates:[...noise,good]},{...base,pageUrl:'https://other.temu.com/a-g-222.html'},{...base,productRevision:0},{...base,pageUrl:'https://www.temu.com/b-g-333.html',preview:noise[0]}],temu).map(x=>[x.key,x.candidates,x.title]),[['temu:111',[good],'Wall art']]);
  assert.equal(L.asset('https://m.media-amazon.com/images/I/real.jpg','amazon',amazon),'https://m.media-amazon.com/images/I/real.jpg');
  assert.equal(L.asset('https://m.media-amazon.com/images/G/01/store.jpg','amazon',amazon),'');
});

test('intake uses product keys, keeps missing titles empty and numbers trial contiguously',()=>{
  const flow={trial:true,rules:{prefix:'T-',start:1,digits:3}};
  const rows=Array.from({length:5},(_,i)=>({key:'temu:'+i,preview:'same',title:''}));
  const chosen=L.intake({entries:[],flow},rows,5000,new Set(['temu:0']));
  assert.deepEqual(chosen.map(x=>[x.key,x.number,x.title]),[['temu:1','T-001',''],['temu:2','T-002',''],['temu:3','T-003','']]);
});

test('Temu storefront rows reject conflicting and duplicate seller claims',()=>{
  const product=n=>'https://www.temu.com/art-g-'+n+'.html';
  const cases=['','?MALL_ID=1','?mall_id=2','?mall_id=1&MALL_ID=1','?mall_id='];
  assert.deepEqual(cases.map(q=>L.temuSellerEvidence(product(1)+q,'1')),['unknown','match','conflict','conflict','conflict']);
  const inputs=cases.map((q,i)=>({productRevision:L.revision,pageUrl:product(i+1)+q,preview:'https://img.kwcdn.com/product/open/art.jpg'}));
  assert.deepEqual(L.rows(inputs,temu).map(x=>x.key),['temu:1','temu:2']);
});

test('Temu main-image layers resolve only known thumbnail transforms on product CDN',()=>{
  const base='https://img.kwcdn.com/product/open/a-goods.jpeg';
  assert.equal(L.temuOriginal(base+'?imageView2/2/w/500/q/70/format/avif%7CimageVqr/2'),base);
  assert.equal(L.temuOriginal(base+'?imageView2/2/w/150/q/50/format/avif'),base);
  assert.equal(L.temuOriginal(base+'?token=example'),'');
  assert.equal(L.temuOriginal(base.replace('img.kwcdn.com','cdn.example.com')),'');
});

test('an accumulating storefront snapshot retains products beyond the first 500',()=>{
  const inputs=Array.from({length:2205},(_,i)=>({productRevision:L.revision,pageUrl:'https://www.temu.com/art-g-'+(i+1)+'.html',preview:'https://img.kwcdn.com/product/open/art'+(i+1)+'.jpg'}));
  const rows=L.rows(inputs,temu);
  assert.equal(rows.length,2205);
  const b={entries:rows.slice(0,500),flow:{rules:{prefix:'WA-',start:1,digits:4}}};
  const appended=L.intake(b,rows);
  assert.equal(appended.length,1705);
  assert.deepEqual([appended[0].key,appended[0].number,appended.at(-1).key,appended.at(-1).number],['temu:501','WA-0501','temu:2205','WA-2205']);
});
