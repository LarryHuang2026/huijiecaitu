'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {openDatabase}=require('../src/database');
const {createAuth}=require('../src/auth');
const {createAdmin}=require('../src/admin');
const {createPayments}=require('../src/payments');
const {createMockProvider,createMockMailer}=require('../src/providers/mock');
const {createApi,parseCsv}=require('../src/api');

test('HTTP 管理员权限、登录、兑换和签名授权',async()=>{
  const db=openDatabase(':memory:'), secret='x'.repeat(32), token='y'.repeat(32);
  const mailer=createMockMailer(), auth=createAuth({db,secret,mailer}), admin=createAdmin({db,secret});
  const provider=createMockProvider('z'.repeat(32));
  const payments=createPayments({db,provider});
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
  const server=createApi({db,auth,admin,payments,adminToken:token,privateKey:privateKey.export({type:'pkcs8',format:'pem'})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  async function call(path,body,bearer) {
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(bearer?{authorization:'Bearer '+bearer}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    return {...await response.json(),status:response.status};
  }
  try {
    assert.equal((await call('/healthz')).status,200);
    assert.equal((await call('/api/admin/codes',{})).status,401);
    assert.equal((await call('/api/admin/codes',{},'wrong')).status,401);
    assert.equal((await call('/api/orders',{plan:'yearly_99',channel:'wechat'})).status,401);
    assert.equal((await call('/api/licenses/redeem',{code:'invalid'})).status,401);
    const code=(await call('/api/admin/codes',{},token)).codes[0];
    await call('/api/auth/email/send',{email:'a@example.com'});
    const login=await call('/api/auth/email/verify',{email:'a@example.com',code:mailer.inbox[0].code,device_id:crypto.randomUUID()});
    const license=(await call('/api/licenses/redeem',{code},login.token)).license;
    assert.ok(crypto.verify(null,Buffer.from(license.payload,'base64url'),publicKey,Buffer.from(license.signature,'base64url')));
    const claim=admin.claimPending;
    admin.claimPending=()=>{throw Error('internal database details');};
    const failedRefresh=await call('/api/licenses/refresh',{},login.token);
    assert.equal(failedRefresh.status,500);
    assert.doesNotMatch(failedRefresh.error,/database details/);
    admin.claimPending=claim;
    assert.equal((await call('/api/licenses/redeem',{code},login.token)).status,400);
    const protectedDevice=crypto.randomUUID();
    const csv='identifier,type,plan,expires_in_days,note,tag,email\n'+
      'a@example.com,email,admin_free,365,有效,beta,\n'+
      'bad,email,admin_free,365,无效,beta,\n'+
      protectedDevice+',device_id,admin_free,,待领取,beta,owner@example.com\n';
    const imported=await fetch(base+'/api/admin/grants/import',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'text/csv'},body:csv});
    const rows=(await imported.json()).results;
    assert.deepEqual(rows.map(row=>row.ok),[true,false,true]);
    assert.deepEqual(rows.map(row=>row.row),[2,3,4]);
    assert.equal(rows[2].pending,true);
    await call('/api/admin/grants',{type:'email',identifier:'pending@example.com',tag:'beta'},token);
    const shared=(await call('/api/admin/codes',{},token)).codes[0];
    await call('/api/auth/email/send',{email:'b@example.com'});
    const hijack=await call('/api/auth/email/verify',{email:'b@example.com',code:mailer.inbox.at(-1).code,device_id:protectedDevice});
    assert.equal(hijack.status,400);
    assert.equal(db.prepare('SELECT device_id FROM devices WHERE device_id=?').get(protectedDevice),undefined);
    const second=await call('/api/auth/email/verify',{email:'b@example.com',code:mailer.inbox.at(-1).code,device_id:crypto.randomUUID()});
    const competing=await Promise.all([call('/api/licenses/redeem',{code:shared},login.token),call('/api/licenses/redeem',{code:shared},second.token)]);
    assert.deepEqual(competing.map(result=>result.status).sort(),[200,400]);
    assert.equal(db.prepare("SELECT count(*) AS n FROM licenses WHERE source='redeem_code'").get().n,2);
    await call('/api/admin/grants',{type:'user_id',identifier:second.userId,tag:'beta'},token);
    for(const path of ['/api/admin/users','/api/admin/licenses?tag=beta','/api/admin/grants/pending?tag=beta','/api/admin/audit']) {
      const join=path.includes('?')?'&':'?';
      const first=await call(path+join+'limit=1',undefined,token);
      assert.equal(first.next_offset,1);
      const key=path.includes('users')?'users':path.includes('licenses')?'licenses':path.includes('pending')?'pending':'audit';
      const next=await call(path+join+'limit=1&offset=1',undefined,token);
      assert.equal(first[key].length,1);
      assert.equal(next[key].length,1);
      assert.notDeepEqual(first[key][0],next[key][0]);
      if(key==='pending') assert.ok(!Object.hasOwn(first[key][0],'identifier_hash'));
    }
    assert.equal((await call('/api/admin/users?limit=0',undefined,token)).status,400);
    assert.equal((await call('/api/admin/users?offset=-1',undefined,token)).status,400);
    const order=await call('/api/orders',{plan:'yearly_99',channel:'wechat'},login.token);
    const notification=JSON.stringify({merchantId:'mock-merchant',eventId:'bad-amount',orderId:order.orderId,
      providerOrder:'mock-'+order.orderId,transactionId:'tx',amount:1,currency:'CNY',channel:'wechat',status:'paid'});
    const rejected=await fetch(base+'/api/payments/notify/mock',{method:'POST',headers:{'x-mock-signature':provider.sign(notification)},body:notification});
    assert.equal(rejected.status,400);
    assert.equal((await fetch(base+'/api/payments/notify/mock',{method:'POST',headers:{'x-mock-signature':provider.sign(notification)},body:notification})).status,400);
    assert.equal((await call('/api/admin/payment-incidents')).status,401);
    const incidents=await call('/api/admin/payment-incidents',undefined,token);
    assert.equal(incidents.incidents[0].order_id,order.orderId);
    assert.equal(incidents.incidents[0].reason,'支付通知校验失败');
    assert.equal(incidents.incidents[0].occurrences,2);
    assert.equal(incidents.incidents.length,1);
    assert.equal((await call('/api/admin/orders/%ZZ/reconcile',{},token)).status,400);
    assert.equal((await call('/api/admin/orders/'+order.orderId+'/reconcile',{},token)).state,'pending_payment');
    assert.equal((await call('/api/admin/orders/'+order.orderId+'/close',{},token)).state,'closed');
    const sendCode=mailer.sendCode;
    mailer.sendCode=async()=>{throw Error('private provider detail');};
    const failedMail=await call('/api/auth/email/send',{email:'mail-failure@example.com'});
    assert.equal(failedMail.status,503);
    assert.equal(failedMail.error,'验证码发送失败，请稍后再试');
    mailer.sendCode=sendCode;
  } finally {await new Promise(r=>server.close(r));db.close();}
});

test('CSV 支持引号与逗号',()=>{
  const rows=parseCsv('identifier,type,plan,expires_in_days,note,tag\nA@example.com,email,admin_free,365,"好友,内测",beta\n');
  assert.equal(rows[0].note,'好友,内测');
});

test('仅信任配置的反向代理并从右向左确定客户端 IP',()=>{
  const {clientAddress}=require('../src/api');
  const request=(peer,forwarded)=>({socket:{remoteAddress:peer},headers:{'x-forwarded-for':forwarded}});
  assert.equal(clientAddress(request('203.0.113.2','198.51.100.8'),new Set()),'203.0.113.2');
  assert.equal(clientAddress(request('127.0.0.1','198.51.100.8, 203.0.113.9, 127.0.0.1'),new Set(['127.0.0.1'])),'203.0.113.9');
  assert.throws(()=>clientAddress(request('127.0.0.1','invalid'),new Set(['127.0.0.1'])),/无效/);
});
