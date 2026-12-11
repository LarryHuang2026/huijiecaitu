const test=require('node:test');
const assert=require('node:assert/strict');
const S=require('../shop-core');
const temu='https://www.temu.com/mall.html?mall_id=123456';
const amazon='https://www.amazon.com/s?me=A1SHOP123';

test('store identity is platform + market + seller, not a name or a product referrer',()=>{
  assert.deepEqual(S.route(temu+'&_bg_fs=1&goods_id=42&refer_page_el_sn=12&utm_source=x&page=1'),
    {...S.route(temu), key:'page',index:1});
  assert.equal(S.route(amazon).scope,S.route('https://www.amazon.com/s?seller=A1SHOP123&i=merchant-items').scope);
  for(const link of [temu+'&filter_items=1%3A1',temu+'&mall_id=333',amazon+'&k=art',amazon+'&seller=A1SHOP123',amazon+'&page=2&offset=25','https://www.amazon.com/s?k=art','https://www.amazon.com/stores/MyBrand/page/P1','https://www.amazon.com/sp?seller=A1SHOP123',amazon.replace('amazon.com','amazon.com.evil.test'),temu.replace('https:','http:')]) assert.equal(S.route(link),null,link);
});

test('next uses the published link only within seller and country, in forward order',()=>{
  for(const store of [temu,amazon]) {
    const start=S.route(store), second=store+'&page=2';
    assert.deepEqual(S.next(start,second,['first']),{page:'page=2',url:second});
    assert.equal(S.next(start,second,['first','page=2']),null);
    assert.equal(S.next(start,store+'&page=3',[]),null);
    assert.equal(S.next(S.route(second),store,[]),null);
    assert.equal(S.next(S.route(second),store+'&offset=5',[]),null);
    assert.equal(S.next(start,second.replace(/123/g,'321'),[]),null);
  }
  assert.equal(S.next(S.route(amazon),amazon.replace('amazon.com','amazon.ca')+'&page=2',[]),null);
});

test('filtered and later Temu pages can offer a same-store first-page link but cannot start a full scan',()=>{
  const filtered=temu+'&filter_items=1%3A1&goods_id=42&_bg_fs=1&_x_sessn_id=example';
  assert.equal(S.route(filtered),null);
  assert.equal(S.temuAllProducts(filtered),temu);
  assert.equal(S.route(temu+'&page=2').first,false);
  assert.equal(S.temuAllProducts(temu+'&page=2'),temu);
  for(const link of [temu,temu+'&page=1',filtered+'&mall_id=333',filtered+'&unknown_scope=1',filtered+'&page=0',
    filtered.replace('temu.com','temu.com.evil.test'),filtered.replace('https:','http:'),amazon+'&page=2',temu.replace('/mall.html','/search_result.html')+'&filter_items=1']) {
    assert.equal(S.temuAllProducts(link),'',link);
  }
});

test('next can preserve missing cards; no end with missing cards, no product area or ambiguous markers',()=>{
  const d={area:true,control:'end',bottom:true,rows:5,unresolved:0,stable:true,age:2000,idle:1200};
  assert.equal(S.decide(d),'end');
  assert.equal(S.decide({...d,control:'next'}),'next');
  assert.equal(S.decide({...d,control:'next',unresolved:9}),'next');
  assert.equal(S.decide({...d,bottom:false}),'scroll');
  assert.equal(S.decide({...d,control:'more',rows:0}),'more');
  for(const override of [{unresolved:1},{rows:0},{control:'unknown'},{control:'more',pressed:true},{stable:false}]) {
    assert.equal(S.decide({...d,...override}),'wait');
    assert.equal(S.decide({...d,...override,idle:13000}),'timeout');
  }
  assert.equal(S.decide({...d,age:S.maxPageTime}),'timeout');
  assert.equal(S.decide({...d,bottom:false,canScroll:false}),'wait');
  assert.equal(S.decide({...d,canScroll:true}),'scroll');
  assert.equal(S.decide({...d,canScroll:true,idle:450,sinceScroll:450}),'scroll');
  assert.equal(S.decide({...d,canScroll:true,idle:450,sinceScroll:250}),'wait');
  assert.equal(S.decide({...d,idle:450,sinceScroll:450}),'wait');
  assert.equal(S.decide({...d,canScroll:true,age:600000}),'scroll');
});

test('whole-shop start resolves known seller entries without changing marketplace or seller',()=>{
  const canada='https://www.amazon.ca/s?seller=A1SHOP123&marketplaceID=A2EUQ1WTGCTBG2';
  assert.equal(S.home(temu+'&filter_items=1%3A1&goods_id=42&page=3'),temu);
  assert.equal(S.home(canada+'&page=4&ref=nav'),canada);
  assert.equal(S.home(canada.replace('/s?','/sp?')+'&asin=B000000001'),canada);
  assert.equal(S.home(temu),temu);
  for (const u of [temu+'&unknown=1',temu+'&mall_id=2',canada+'&me=A2SHOP123',canada+'&k=art',canada.replace('/s?','/stores/Brand/page/1?'),temu.replace('/mall.html','/art-g-42.html')]) assert.equal(S.home(u),'',u);
});

test('Temu collection entry with the reported scene marker preserves shop identity and strips it from checkpoints',()=>{
  const shared=temu+'&_bg_fs=1&sticky_type=3&scene_source=hniast&_x_sessn_id=example&refer_page_name=collect&refer_page_id=example&refer_page_sn=10033';
  assert.deepEqual(S.route(shared),S.route(temu));
  assert.equal(S.home(shared),shared);
  assert.equal(S.home(shared+'&page=2&filter_items=1%3A1'),temu);
  assert.equal(S.pageUrl(shared+'&page=2'),temu+'&page=2');
  assert.deepEqual(S.resumeSource({scope:S.route(temu).scope,shop:{page:'first'}},shared),{loc:S.route(temu),opening:''});
  for(const url of [shared.replace('hniast','unknown'),shared+'&scene_source=other',shared+'&unknown_scope=1',shared+'&mall_id=123457',amazon+'&scene_source=hniast','https://www.temu.com/bgn_no_access.html?mall_id=123456']) {
    assert.equal(S.home(url),'',url);
    assert.equal(S.route(url),null,url);
  }
  assert.equal(S.route(shared+'&filter_items=1%3A1'),null);
});

test('paused shops can open their own first page, but cannot discard later-page checkpoints',()=>{
  const {scope}=S.route(temu);
  const filtered=temu+'&filter_items=1%3A1&goods_id=42';
  const flow={scope,shop:{page:'first',epoch:'active'}};
  assert.deepEqual(S.resumeSource(flow,temu),{loc:S.route(temu),opening:''});
  for(const link of [filtered,temu+'&page=4']) assert.deepEqual(S.resumeSource(flow,link),{loc:S.route(temu),opening:temu});
  for(const link of [filtered+'&unknown=1',filtered.replace('123456','123457'),amazon]) assert.equal(S.resumeSource(flow,link),null);
  flow.shop.page='page=2';
  flow.shop.turn={epoch:'active',from:'page=2',to:'page=3'};
  for(const link of [temu,filtered,temu+'&page=4']) assert.equal(S.resumeSource(flow,link),null);
  assert.equal(S.resumeSource(flow,temu+'&page=3').opening,'');
  assert.equal(S.resumeSource(flow,temu+'&page=3&filter_items=1%3A1'),null);
  flow.shop.turn.epoch='old';
  assert.equal(S.resumeSource(flow,temu+'&page=3'),null);
  const ca=amazon.replace('.com','.ca');
  assert.equal(S.resumeSource({scope:S.route(ca).scope,shop:{page:'first'}},amazon+'&page=2'),null);
});

test('a recorded page URL restores the exact same-store page from a new tab, never another market',()=>{
  const page=temu+'&offset=51', loc=S.route(page);
  const flow={scope:loc.scope,shop:{page:loc.page,pageUrl:page+'&refer_page_id=tracking&_x_sessn_id=private'}};
  assert.equal(S.pageUrl(flow.shop.pageUrl),page);
  assert.deepEqual(S.resumeSource(flow,temu+'&filter_items=1%3A1'),{loc,opening:page});
  assert.equal(S.resumeSource(flow,temu.replace('123456','999')),null);
  assert.equal(S.resumeSource(flow,temu+'&unknown_scope=1'),null);
  assert.equal(S.resumeSource({...flow,shop:{...flow.shop,pageUrl:temu+'&page=4'}},temu),null);
  const ca=amazon.replace('.com','.ca')+'&page=2';
  assert.equal(S.resumeSource({scope:S.route(ca).scope,shop:{page:'page=2',pageUrl:ca}},amazon),null);
});

test('direct open uses only the recorded safe page without guessing or copying private parameters',()=>{
  for(const url of [temu+'&offset=51',amazon.replace('.com','.ca')+'&page=2']) {
    const loc=S.route(url), flow={scope:loc.scope,shop:{storeId:loc.id,platform:loc.kind,page:loc.page,pageUrl:url+'&_x_sessn_id=private'}};
    assert.deepEqual(S.recordedPage(flow),{loc,url});
    for(const invalid of [undefined,url+'&unknown=1',url+'&filter_items=1',url.replace(loc.id,'999999999'),url.replace('/mall.html','/bgn_no_access.html').replace('/s?','/sp?')]) {
      assert.equal(S.recordedPage({...flow,shop:{...flow.shop,pageUrl:invalid}}),null);
    }
    assert.equal(S.recordedPage({...flow,scope:S.route(url.replace('.ca','.com').replace('www.temu','temu')).scope}),null);
    assert.equal(S.recordedPage({...flow,shop:{...flow.shop,page:'first'}}),null);
    assert.equal(S.recordedPage({...flow,shop:{...flow.shop,storeId:'999999999'}}),null);
  }
  assert.equal(S.recordedPage(null),null);
});

test('repair only opens a recorded historical page with known unresolved IDs',()=>{
  const later=temu+'&page=3', loc=S.route(later), second=temu+'&page=2';
  const sh={storeId:loc.id,platform:loc.kind,page:loc.page,pageUrl:later,finishedPages:['first','page=2'],gaps:{
    first:{pending:['temu:13']},'page=2':{pending:['temu:21']},'page=3':{pending:['temu:31'],url:later}
  }};
  const flow={scope:loc.scope,shop:sh};
  assert.deepEqual(S.gapPage(flow,'first'),{loc:S.route(temu),url:temu});
  assert.equal(S.gapPage(flow,'page=2'),null,'never guess a legacy later page');
  assert.equal(S.gapPage(flow,'page=3'),null,'current page has its own resume path');
  sh.gaps['page=2'].url=second+'&_x_sessn_id=private';
  assert.deepEqual(S.gapPage(flow,'page=2'),{loc:S.route(second),url:second});
  for(const url of [later,second.replace('123456','789012'),second.replace('www.temu.com','temu.com'),second+'&filter_items=1']) {
    sh.gaps['page=2'].url=url;
    assert.equal(S.gapPage(flow,'page=2'),null,url);
  }
  sh.gaps.first.pending=[];
  sh.gaps.first.unknown=true;
  assert.equal(S.gapPage(flow,'first'),null);
});

test('only a verified product anchors progress; seek requires an intact verified prefix',()=>{
  const documentId='1cfba1e7-d819-481a-a8f2-8c07f2f7d823';
  const anchor={key:'temu:3',documentId,offset:-30};
  const verified=['temu:1','temu:2','temu:3','temu:4'];
  const saved=S.checkpoint(anchor,'first',verified);
  assert.deepEqual(saved,{...anchor,page:'first'});
  const scrolled=S.checkpoint({...anchor,scrollTop:2345},'first',verified);
  assert.deepEqual(scrolled,{...anchor,scrollTop:2345,page:'first'});
  for(const bad of [NaN,-1,1.5,'120']) assert.equal(S.checkpoint({...anchor,scrollTop:bad},'first',verified).scrollTop,undefined);
  assert.equal(S.checkpoint({...anchor,key:'temu:9'},'first',verified),null);
  assert.equal(S.checkpoint({...anchor,offset:NaN},'first',verified),null);
  const current={documentId,visible:{...anchor,offset:-32},ordered:['temu:2','temu:3'],verified};
  assert.equal(S.resumePosition(saved,current),'keep');
  assert.equal(S.resumePosition(saved,{...current,uncertain:true}),'keep'); // pending IDs stay tracked; replay only if needed
  assert.equal(S.resumePosition(saved,{...current,documentId:'new'}),'replay');
  const fresh={...current,documentId:'new',visible:null,ordered:[...verified,'temu:7']};
  assert.equal(S.resumePosition(saved,fresh),'seek');
  for(const d of [{...fresh,ordered:['temu:1','temu:7','temu:2','temu:3']},{...fresh,uncertain:true},{...fresh,ordered:['temu:3','temu:2','temu:1']},{...current,visible:{...anchor,offset:10}}]) {
    assert.equal(S.resumePosition(saved,d),'replay');
  }
});

test('an unconfirmed area or explicitly loading list receives bounded grace',()=>{
  const d={area:true,stable:true,control:'loading',bottom:true,rows:349,unresolved:9,idle:15000,age:16000};
  assert.equal(S.decide(d),'wait');
  assert.equal(S.decide({...d,idle:35000}),'timeout');
  assert.equal(S.decide({...d,control:'unknown'}),'timeout');
  for(const stable of [true,false]) {
    const missing={...d,stable,area:false,control:'more',canScroll:true};
    assert.equal(S.decide({...missing,idle:34999}),'wait');
    assert.equal(S.decide({...missing,idle:35000}),'timeout');
  }
  assert.equal(S.recovery({...d,canRewind:true}),'');
  assert.equal(S.recovery({...d,control:'unknown',canRewind:true}),'rewind');
  assert.equal(S.recovery({...d,control:'unknown',canRewind:true,rewound:true}),'');
  const more={age:16000,control:'more',pressed:true,moreReady:true};
  assert.equal(S.recovery(more),'retry-more');
  assert.equal(S.recovery({...more,moreRetried:true}),'');
  assert.equal(S.recovery({...more,moreReady:false}), '');
  assert.equal(S.recovery({...more,age:S.maxPageTime}),'');
});

test('a reachable tail action does not require the grid box to reach bottom, but finish and next still do',()=>{
  const d={area:true,stable:true,control:'more',bottom:false,canScroll:false,rows:2,unresolved:0,idle:1200,age:2000,moreReady:true};
  assert.equal(S.decide(d),'more');
  assert.equal(S.decide({...d,moreReady:false}),'wait');
  assert.equal(S.decide({...d,canScroll:true}),'scroll');
  assert.equal(S.decide({...d,control:'next'}),'wait');
  assert.equal(S.decide({...d,control:'end'}),'wait');
});

test('a slow load-more blocks scroll, retries and finalization until the grace expires or new rows arrive',()=>{
  const d={area:true,stable:true,control:'more',bottom:true,rows:373,unresolved:0,age:40000,pressed:true};
  for(const control of ['more','next','end','loading','unknown']) {
    for(const canScroll of [true,false]) {
      assert.equal(S.decide({...d,control,canScroll,idle:29000,sinceMore:29999}),'wait');
    }
  }
  assert.equal(S.decide({...d,idle:30000,sinceMore:30000}),'timeout');
  assert.equal(S.recovery({...d,moreReady:true}),'retry-more');
  assert.equal(S.decide({...d,pressed:false,control:'end',idle:1100,sinceMore:4000}),'end');
  for(const scrollDelay of [600,900]) {
    assert.equal(S.decide({...d,pressed:false,canScroll:true,idle:1100,scrollDelay,sinceScroll:scrollDelay-1}),'wait');
    assert.equal(S.decide({...d,pressed:false,canScroll:true,idle:1100,scrollDelay,sinceScroll:scrollDelay}),'scroll');
  }
});

test('load-more text is exact across supported locales, not a prefix match',()=>{
  for(const s of ['查看更多',' 查看更多商品 ','載入更多商品','View   More Products','SEE MORE','Afficher plus de produits','Voir plus d’articles']) assert.equal(S.moreLabel(s),true,s);
  for(const s of ['查看更多评论','查看更多推荐商品','View more reviews','Show more sellers','Read more','加载更多优惠','View product','']) assert.equal(S.moreLabel(s),false,s);
});

test('explicit next labels and numbered links require an exact adjacent page on the same store',()=>{
  for(const s of ['下一页','下一頁',' Next   Page ','Page suivante']) assert.equal(S.nextLabel(s),true,s);
  for(const s of ['Previous','›','Next page of reviews','查看更多','下一页评论']) assert.equal(S.nextLabel(s),false,s);
  const first=S.route(temu), second=temu+'&page=2', third=temu+'&page=3';
  assert.equal(S.numberedNext(first,second,'1','2'),true);
  assert.equal(S.numberedNext(S.route(second),third,'2','3'),true);
  for(const args of [[second,'2','3'],[second,'','2'],[third,'1','2'],[second.replace('123456','999'),'1','2'],[temu+'&offset=2','1','2']]) assert.equal(S.numberedNext(first,...args),false);
});

test('scan messages distinguish absence, ambiguity, and a visible unscoped control',()=>{
  assert.match(S.scanSummary({scroll:'none',control:'unknown',areaHint:'missing'}),/商品区未确认，未执行翻页匹配/);
  assert.match(S.scanSummary({scroll:'none',control:'unknown',areaHint:'ambiguous',controlHint:'unscoped'}),/多个候选.*疑似翻页按钮.*未自动点击/);
  assert.match(S.scanSummary({scroll:'page',control:'unknown',controlHint:'unsafe-next'}),/顺序异常，未打开/);
  assert.match(S.scanSummary({scroll:'page',control:'more',areaHint:'retained'}),/沿用本页已核对的商品区/);
  assert.match(S.scanSummary({scroll:'none',control:'unknown',areaHint:'conflict'}),/店铺冲突，未收录或翻页/);
});

test('shop area probe has a fixed, bounded schema and never returns raw page data',()=>{
  const loc=S.route(temu+'&_x_sessn_id=private');
  const raw={version:S.version,area:'arbitrary DOM text',counters:{stores:1,cards:-2,grids:15000,fullHTML:'private'},
    currentIssues:{waitingImage:2,imageConflict:-1,fullHTML:'private'},unidentified:true,
    url:temu,controls:12,shapes:Array(12).fill({label:'more',type:'button',storeDepth:99,disabled:true,href:'private'})};
  const p=S.probeReport(loc,raw,{gaps:{first:{pending:['temu:734','temu:735','temu:736'],issues:{'temu:734':'waitingImage','temu:735':'private'}}},
    coverage:{page:'page=2',pending:['temu:734','temu:736'],issues:{'temu:734':'association','temu:736':'pendingPixels'},unknown:true}});
  assert.deepEqual(p.counters,{stores:1,grids:10000,cards:0});
  assert.deepEqual(p.currentIssues,{counts:{association:0,waitingImage:2,unrecognizedImage:0,imageConflict:0,pendingPixels:0},unidentified:true});
  assert.deepEqual(p.batchPending,{counts:{mixed:1,unverified:1,pendingPixels:1},unidentified:true});
  assert.equal(p.area,'unknown');
  assert.equal(p.shapes.length,6);
  assert.deepEqual(p.shapes[0],{label:'more',type:'button',storeDepth:-1,priorButton:false,disabled:true,hit:false});
  assert.doesNotMatch(JSON.stringify(p),/private|https:|arbitrary DOM text|temu:73/);
});

test('unconfirmed IDs are deduplicated across pages and legacy entries retain a fallback reason',()=>{
  const sh={gaps:{first:{pending:['temu:1','temu:2'],unknown:false,issues:{'temu:2':'association'}},'page=2':{pending:['temu:4'],unknown:false}},coverage:{page:'page=2',pending:['temu:2','temu:3'],unknown:true,issues:{'temu:3':'waitingImage'}}};
  assert.deepEqual(S.outstanding(sh),{count:3,unknown:true});
  assert.deepEqual(S.gapDetails(sh),[
    {page:'first',unknown:false,pending:[{key:'temu:1',reason:'unverified'},{key:'temu:2',reason:'association'}]},
    {page:'page=2',unknown:true,pending:[{key:'temu:2',reason:'unverified'},{key:'temu:3',reason:'waitingImage'}]}
  ]);
});
