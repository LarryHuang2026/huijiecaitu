const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core');
const W = require('../workbook');
const { zipSync, unzipSync } = require('../vendor/fflate');
const base = 'https://shop.example/results';
const px = 'https://images.pexels.com/photos/123/pexels-photo-123.jpeg';
const progress = (statuses, options = {}) => C.batchProgress({ mode:'image_title', entries:statuses.map(status => ({ status })), ...options });
test('batch progress counts success, failed, processing and waiting separately', () => {
  assert.deepEqual(progress(['done','failed','preparing','submitting','downloading','queued']), {
    total:6, done:1, failed:1, unverified:0, processing:3, remaining:1, exported:0, writing:false, excel:'waiting', status:'running'
  });
  assert.equal(progress(['queued'], { paused:true }).status, 'paused');
  assert.equal(progress(['done','failed'], { paused:true }).status, 'failed');
  assert.equal(progress(['done','queued']).status, 'queued');
  assert.equal(progress([], { mode:'image_only' }).status, 'queued');
});
test('missing download history is neither success, a pending download nor a retryable failure', () => {
  const p=progress(['done','unverified'],{lastExport:{count:1}});
  assert.deepEqual([p.done,p.failed,p.remaining,p.unverified,p.excel,p.status],[1,0,0,1,'partial','unverified']);
  assert.deepEqual(C.sheetRows([{status:'unverified',number:'0001',title:'Old'}]),[]);
});
test('image-only batch completes when every image is verified', () => {
  assert.equal(progress(['done','done'], { mode:'image_only' }).status, 'complete');
  assert.equal(progress(['done','failed'], { mode:'image_only' }).status, 'failed');
});
test('Excel is a separate gate; partial, pending, writing and errors are not full delivery', () => {
  assert.equal(progress(['done','failed'], { lastExport:{count:1} }).excel, 'partial');
  for (const [details, excel] of [[{},'pending'], [{lastExport:{count:1}},'partial'],
    [{exportJob:{status:'preparing'}},'writing'], [{exportJob:{status:'failed',pendingSubmission:true}},'unconfirmed'], [{exportRequested:true},'writing'], [{exportError:'interrupted'},'error']]) {
    assert.equal(progress(['done','done'], details).excel, excel);
    assert.equal(progress(['done','done'], details).status, 'imagesComplete');
  }
  assert.equal(progress(['done','done'], { lastExport:{count:2} }).status, 'complete');
  assert.notEqual(progress(['done','failed'], { lastExport:{count:2} }).status, 'complete');
});
test('empty, HTML, credentials and non-HTTP candidates never become the current page', () => {
  assert.equal(C.capture({ candidates: ['', '  ', 'javascript:foo', base, '#abc', 'https://u:p@example.com/x', '/product.html'] },base),null);
});
test('a missing workbook cannot count as full delivery; an explicit re-export is shown as writing', () => {
  const lastExport={count:2,unavailable:'missing'};
  const missing=progress(['done','done'],{lastExport});
  assert.equal(missing.exported,0);
  assert.equal(missing.excel,'error');
  assert.equal(missing.status,'imagesComplete');
  assert.equal(progress(['done','done'],{lastExport,exportRequested:true}).excel,'writing');
  assert.equal(progress(['done','done'],{lastExport:{count:2},exportDirty:true}).status,'imagesComplete');
});
test('Pexels variants deduplicate by photo ID; preserve source link separately', () => {
  const x = C.capture({ preview:px+'?w=400', candidates:[px+'?w=900','https://images.pexels.com/photos/456/a.jpg'], pageUrl:'/photo/spring-123/', title:'  Spring  fields ', titleSource:'图片描述' },base);
  assert.equal(x.key,'pexels:123'); assert.equal(x.pexelsOriginal,px);
  assert.deepEqual(x.candidates,[px,px+'?w=900',px+'?w=400']);
  assert.equal(x.pageUrl,'https://shop.example/photo/spring-123/');
  assert.equal(x.title,'Spring fields');
});
test('different product images remain independent', () => {
  assert.notEqual(C.capture({ preview:'/one.jpg', pageUrl:'/product/abc' },base).key,C.capture({ preview:'/two.jpg', pageUrl:'/product/abc' },base).key);
});
test('batch numbering preserves manual choices and skips their collisions', () => {
  const rows = [{number:''},{number:'wa-0001'},{number:''}];
  const options = { prefix:'WA-',start:1,digits:4 };
  assert.deepEqual(C.numberRows(rows,options).map(x=>x.number),['WA-0002','wa-0001','WA-0003']);
  assert.deepEqual(C.numberRows(rows,{...options,replace:true}).map(x=>x.number),['WA-0001','WA-0002','WA-0003']);
});
test('invalid sequence settings and overflow are rejected', () => {
  for (const o of [{start:-1,digits:2},{start:0,digits:0},{start:1.5,digits:2},{start:0,digits:13},{start:Number.MAX_SAFE_INTEGER,digits:1},{start:1,digits:2,prefix:'../'}]) {
    assert.throws(()=>C.numberRows([{number:''},{number:''}],{ prefix:'', ...o }));
  }
});
test('Windows reserved and illegal names; duplicates are case-insensitive', () => {
  for (const number of ['',' 001','01.','01.jpg','CON','NUL.txt','LPT²','foo/bar','foo\\bar','foo?','a\u0000b']) assert.ok(C.nameError(number),number);
  assert.equal(C.nameError('0001'),'');
  assert.equal(C.validateNames([{number:'ab'},{number:'AB'},{number:'é'},{number:'e\u0301'}]).length,4);
});
test('browser confirmation excludes interrupted, missing and renamed images', () => {
  const expected = '绘界下图/test/001.jpg';
  const actual = {state:'complete', filename:'C:\\Downloads\\绘界下图\\test\\001.jpg',exists:true};
  assert.equal(C.resultOf(actual,expected).status,'done');
  assert.equal(C.resultOf({...actual,filename:'C:/Downloads/绘界下图/test/001 (1).jpg'},expected).status,'failed');
  assert.equal(C.resultOf({...actual,exists:false},expected).status,'failed');
  assert.equal(C.resultOf({...actual,state:'interrupted'},expected).status,'failed');
  assert.equal(C.resultOf({...actual,state:'in_progress'},expected),null);
});
test('disk verification only uses a numbered JPG/PNG in the expected local batch path', () => {
  const dir='绘界采图/batch', number='雪 #%-01', relative=dir+'/'+number+'.jpg';
  const disk=C.localImageUrl;
  assert.equal(disk('D:\\下载\\'+relative.replaceAll('/','\\'),dir,number,relative),
    'file:///D:/%E4%B8%8B%E8%BD%BD/%E7%BB%98%E7%95%8C%E9%87%87%E5%9B%BE/batch/%E9%9B%AA%20%23%25-01.jpg');
  assert.match(disk('/home/me/'+relative,dir,number,relative),/^file:\/\/\/home\/me\//);
  for (const prefix of ['//server/share/','//?/D:/','/tmp/../','D:relative/','a/','https://host/','D:/root:stream/']) {
    assert.equal(disk(prefix+relative,dir,number,relative),'',prefix);
  }
  assert.equal(disk('D:/'+relative,dir,'other',relative),'');
  assert.equal(disk('D:/'+relative,dir,number,'other/batch/'+number+'.jpg'),'');
  assert.equal(C.resultOf({state:'complete',filename:'D:/'+relative,exists:false},relative,false).status,'done');
});
test('magic bytes exclude HTML and unsupported types; decoded separately by browser', () => {
  assert.equal(C.imageExt(Buffer.from('<!doctype html>')),'');
  assert.equal(C.imageExt(Uint8Array.of(255,216,255,224)),'jpg');
  assert.equal(C.imageExt(Buffer.from('524946460000000057454250','hex')),'');
  assert.equal(C.imageExt(Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001','hex')),'png');
});
test('raster dimensions come from PNG IHDR or a length-checked JPEG frame', () => {
  const png=Buffer.from('89504e470d0a1a0a0000000d494844520000100000001000','hex');
  assert.deepEqual(C.imageDimensions(png,'png'),[4096,4096]);
  png.writeUInt32BE(0xffffffff,16);
  assert.deepEqual(C.imageDimensions(png,'png'),[4294967295,4096]);
  const jpg=Buffer.from('ffd8ffe00006ffc00000ffc20008080020001003','hex');
  assert.deepEqual(C.imageDimensions(jpg,'jpg'),[16,32]);
  assert.equal(C.imageDimensions(jpg.subarray(0,-1),'jpg'),null);
});
test('A/B workbook mapping excludes failures, preserves zero and formula-looking title as text', () => {
  const rows = C.sheetRows([{status:'done',number:'0001',title:'=1+2 & <夏> 🖼'},{status:'failed',number:'0002',title:'不应出现'},{status:'done',number:'0003',title:''}]);
  const x = Buffer.from(unzipSync(W.build(rows,zipSync))['xl/worksheets/sheet1.xml']).toString();
  assert.match(x, /r="A2" t="inlineStr"><is><t xml:space="preserve">0001</);
  assert.match(x, /r="B2" t="inlineStr"><is><t xml:space="preserve">=1\+2 &amp; &lt;夏&gt; 🖼</);
  assert.match(x, /r="A3"[^>]*><is><t[^>]*>0003</);
  assert.doesNotMatch(x,/不应出现|<f>/);
});
test('1000 rows produce 1000 distinct numbers and one consistent workbook', () => {
  const items = Array.from({length:1000},(_,i)=>({id:i,number:'',title:'挂画 '+i,status:'done'}));
  const result = C.numberRows(items,{prefix:'',start:1,digits:4});
  assert.equal(C.validateNames(result).length,0);
  assert.equal(result[999].number,'1000');
  const files = unzipSync(W.build(C.sheetRows(result),zipSync));
  const x = Buffer.from(files['xl/worksheets/sheet1.xml']).toString();
  assert.equal((x.match(/<row /g)||[]).length,1001);
  assert.match(x,/r="B1001"[^>]*><is><t[^>]*>挂画 999</);
});
