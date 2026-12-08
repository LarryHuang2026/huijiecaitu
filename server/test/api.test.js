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
  const payments=createPayments({db,provider:createMockProvider('z'.repeat(32))});
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
  const server=createApi({db,auth,admin,payments,adminToken:token,privateKey:privateKey.export({type:'pkcs8',format:'pem'})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  async function call(path,body,bearer) {
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(bearer?{authorization:'Bearer '+bearer}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,...await response.json()};
  }
  try {
    assert.equal((await call('/api/admin/codes',{})).status,401);
    assert.equal((await call('/api/admin/codes',{},'wrong')).status,401);
    assert.equal((await call('/api/orders',{plan:'yearly_99',channel:'wechat'})).status,401);
    const code=(await call('/api/admin/codes',{},token)).codes[0];
    await call('/api/auth/email/send',{email:'a@example.com'});
    const login=await call('/api/auth/email/verify',{email:'a@example.com',code:mailer.inbox[0].code,device_id:crypto.randomUUID()});
    const license=(await call('/api/licenses/redeem',{code},login.token)).license;
    assert.ok(crypto.verify(null,Buffer.from(license.payload,'base64url'),publicKey,Buffer.from(license.signature,'base64url')));
    assert.equal((await call('/api/licenses/redeem',{code},login.token)).status,400);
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
