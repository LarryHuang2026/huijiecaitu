'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {suite}=require('./browser-harness');
const {openDatabase}=require('../server/src/database');
const {createAuth}=require('../server/src/auth');
const {createAdmin}=require('../server/src/admin');
const {createPayments}=require('../server/src/payments');
const {createMockProvider,createMockMailer}=require('../server/src/providers/mock');
const {createApi}=require('../server/src/api');
const {build}=require('../scripts/build-extension');
const {unzipSync}=require('../vendor/fflate');

(async()=>{
  const db=openDatabase(':memory:'),secret='a'.repeat(32),adminToken='b'.repeat(32);
  const mailer=createMockMailer(),provider=createMockProvider('c'.repeat(32));
  const auth=createAuth({db,secret,mailer}),admin=createAdmin({db,secret}),payments=createPayments({db,provider});
  const keys=crypto.generateKeyPairSync('ed25519');
  const api=createApi({db,auth,admin,payments,adminToken,privateKey:keys.privateKey.export({type:'pkcs8',format:'pem'})});
  let dropNextOrderResponse=false;
  const handler=api.listeners('request')[0];
  api.removeAllListeners('request');
  api.on('request',(req,res)=>{
    if(dropNextOrderResponse && req.method==='POST' && req.url==='/api/orders') {
      dropNextOrderResponse=false;
      res.end=function(){res.destroy();return res;};
    }
    handler(req,res);
  });
  const jpeg=fs.readFileSync(path.join(__dirname,'test.jpg'));
  let failImages=false;
  const site=http.createServer((req,res)=>{
    if(req.url==='/art.jpg') {
      if(failImages) {res.writeHead(503);return res.end();}
      res.writeHead(200,{'content-type':'image/jpeg'});return res.end(jpeg);
    }
    res.writeHead(200,{'content-type':'text/html'});
    res.end('<style>img{width:100px;height:80px}</style><section><div data-hui-shop-grid><article data-product-id="1"><a data-role="product-image" href="/hui-product?id=1"><img src="/art.jpg"></a><h2 data-product-title>测试商品</h2></article></div><p data-testid="end-of-list">End</p></section>');
  });
  await Promise.all([new Promise(r=>api.listen(0,'127.0.0.1',r)),new Promise(r=>site.listen(0,'127.0.0.1',r))]);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'hui-membership-extension-'));
  const publicKey=keys.publicKey.export({type:'spki',format:'der'}).toString('base64url');
  const packaged=unzipSync(build({origin:'http://127.0.0.1:'+api.address().port,publicKey,development:true}));
  for(const [name,bytes] of Object.entries(packaged)) {
    const dest=path.join(root,name);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,bytes);
  }
  const t=suite({extensionPath:root,autoMember:false});
  try {
    const h=await t.launch();
    const page=await h.context.newPage();
    await page.goto('http://127.0.0.1:'+site.address().port+'/hui-list?mall_id=1');
    await page.bringToFront();
    const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,page.url());
    const preview=await h.rpc('LIST_PREVIEW',{tabId});
    assert.equal(preview.rows.length,1,'免费预览可用');
    await assert.rejects(h.rpc('LIST_SHOP_START',{tabId}),/登录|会员/);
    const collected=await h.rpc('LIST_COLLECT',{tabId,link:preview.link,keys:preview.rows.map(row=>row.key)});
    assert.equal(collected.count,1,'未登录时仍可收藏');
    await h.rpc('NUMBER',{options:{prefix:'free-',start:1,digits:4}});
    const item=(await h.rpc('GET')).state.items[0];
    assert.equal(item.number,'free-0001','未登录时仍可手动编号');
    failImages=true;
    const freeBatch=await h.rpc('START',{ids:[item.id],mode:'image_only'});
    await t.wait(async()=>{
      const batch=(await h.rpc('GET')).state.batches.find(row=>row.id===freeBatch.id);
      return batch?.entries[0]?.status==='failed';
    },'未登录时普通下载失败可记录');
    failImages=false;
    await h.rpc('RETRY',{id:freeBatch.id});
    const downloaded=await t.wait(async()=>{
      const batch=(await h.rpc('GET')).state.batches.find(row=>row.id===freeBatch.id);
      if(batch?.entries.some(entry=>entry.status==='failed')) throw Error(batch.entries[0].error);
      return batch?.entries[0]?.status==='done' && batch;
    },'未登录时普通收藏下载成功');
    assert.equal(downloaded.entries[0].number,'free-0001');
    await h.rpc('MEMBER_SEND',{email:'a@example.com'});
    await h.rpc('MEMBER_LOGIN',{email:'a@example.com',code:mailer.inbox.at(-1).code});
    const created=await h.rpc('MEMBER_ORDER',{channel:'wechat'});
    const raw=JSON.stringify({merchantId:'mock-merchant',eventId:'e1',orderId:created.orderId,
      providerOrder:'mock-'+created.orderId,transactionId:'tx1',amount:9900,currency:'CNY',channel:'wechat',status:'paid'});
    const callback=await fetch('http://127.0.0.1:'+api.address().port+'/api/payments/notify/mock',
      {method:'POST',headers:{'x-mock-signature':provider.sign(raw)},body:raw});
    assert.equal(callback.status,200);
    assert.equal((await h.rpc('MEMBER_STATUS')).status,'active');
    const batch=await h.rpc('LIST_SHOP_START',{tabId});
    assert.ok(batch.id,'付款后可启动整店');
    const license=db.prepare("SELECT license_id FROM licenses WHERE source='payment'").get();
    admin.revoke('license',license.license_id);
    await assert.rejects(h.rpc('LIST_SHOP_START',{tabId}),/会员/);
    await assert.rejects(h.rpc('LIST_SHOP_RESUME',{id:batch.id,tabId}),/会员/);
    assert.equal((await h.rpc('LIST_PREVIEW',{tabId})).rows.length,1,'吊销后免费预览仍可用');
    const current=(await h.rpc('MEMBER_STATUS')).deviceId;
    await h.rpc('MEMBER_UNBIND',{deviceId:current});
    const code=admin.generateCodes({})[0];
    await h.rpc('MEMBER_SEND',{email:'b@example.com'});
    await h.rpc('MEMBER_LOGIN',{email:'b@example.com',code:mailer.inbox.at(-1).code});
    assert.equal((await h.rpc('MEMBER_REDEEM',{code})).status,'active');
    let popup=await h.context.newPage();
    await popup.goto(h.ext+'/popup.html#member');
    dropNextOrderResponse=true;
    await popup.locator('#member-wechat').click();
    await popup.locator('#member-order').waitFor({state:'visible'});
    await t.wait(()=>popup.locator('#member-wechat').isEnabled(),'成功操作后按钮恢复');
    assert.equal(await popup.locator('#member-order-status').textContent(),'等待支付','下单响应丢失后恢复已有订单');
    await popup.locator('#member-devices button').click();
    await popup.locator('#member-login').waitFor({state:'visible'});
    assert.equal(await popup.locator('#member-order').isHidden(),true,'解绑当前设备后旧订单不可见');
    assert.equal(await popup.locator('#member-qr').evaluate(canvas=>canvas.getContext('2d').getImageData(0,0,1,1).data[3]),0,'清除旧二维码');
    await popup.locator('#member-email').fill('c@example.com');
    await popup.locator('#member-send').click();
    await t.wait(()=>popup.locator('#member-send').isEnabled(),'发送验证码后按钮恢复');
    await popup.locator('#member-send').click();
    await popup.locator('#member-error').waitFor({state:'visible'});
    await t.wait(()=>popup.locator('#member-send').isEnabled(),'失败操作后按钮恢复');
    await popup.close();
    popup=await h.context.newPage();
    await popup.goto(h.ext+'/popup.html#member');
    await t.wait(async()=>await popup.locator('#member-email').inputValue()==='c@example.com','重新打开后恢复邮箱');
    await popup.locator('#member-code').fill(mailer.inbox.at(-1).code);
    await popup.locator('#member-login-button').click();
    await popup.locator('#member-account').waitFor({state:'visible'});
    assert.equal(await popup.locator('#member-order').isHidden(),true,'新账号不显示旧账号订单');
    await popup.locator('#member-wechat').click();
    await popup.locator('#member-order').waitFor({state:'visible'});
    provider.lookupOrder=async({orderId})=>({merchantId:'mock-merchant',orderId,providerOrder:'mock-'+orderId,
      eventId:'lookup-'+orderId,transactionId:'tx-'+orderId,amount:9900,currency:'CNY',channel:'wechat',status:'paid'});
    await popup.locator('#member-order-refresh').click();
    await popup.locator('#member-order').waitFor({state:'hidden'});
    await t.wait(async()=>(await popup.locator('#member-status').textContent()).includes('年费会员'),'漏回调后手动查单开通');
    await popup.close();
    console.log('通过：未登录收藏、编号、普通下载及失败重试；登录、付款、整店授权、吊销、兑换码及账号切换时清除订单');
  } finally {
    await t.close();
    await Promise.all([new Promise(r=>api.close(r)),new Promise(r=>site.close(r))]);
    db.close();fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
