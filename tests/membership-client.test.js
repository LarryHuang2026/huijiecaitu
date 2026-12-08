'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
global.HuiLicense=require('../license');
const {createClient}=require('../membership-client');

function memoryStorage(initial={}) {
  const data={...initial};
  return {
    data,
    async get(keys) {return Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,data[k]]));},
    async set(values) {Object.assign(data,values);},
    async remove(keys) {for(const key of Array.isArray(keys)?keys:[keys]) delete data[key];}
  };
}
test('联网刷新后离线宽限、吊销和时间回拨',async()=>{
  const keys=crypto.generateKeyPairSync('ed25519');
  const publicKey=keys.publicKey.export({type:'spki',format:'der'}).toString('base64url');
  const device=crypto.randomUUID(),token=crypto.randomBytes(32).toString('base64url');
  const sessionHash=crypto.createHash('sha256').update(token).digest('hex');
  let clock=200000000, mode='online';
  const store=memoryStorage({huiDeviceId:device,huiSession:{token,userId:'u',deviceId:device,scope:'full'}});
  const signed=()=>{
    const raw=Buffer.from(JSON.stringify({version:1,license_id:'l',user_id:'u',device_id:device,
      session_id:sessionHash,plan:'yearly_99',source:'payment',issued_at:clock,
      expires_at:clock+14*86400000,offline_until:clock+7*86400000,features:['shop_download']}));
    return {kid:'v1',payload:raw.toString('base64url'),signature:crypto.sign(null,raw,keys.privateKey).toString('base64url')};
  };
  const request=async()=>{
    if(mode==='offline') throw Error('network');
    return new Response(JSON.stringify(mode==='revoked'?{status:'revoked'}:{status:'active',license:signed()}),{status:200});
  };
  const client=createClient({storage:store,config:{apiOrigin:'https://example.com',publicKeys:{v1:publicKey}},request,now:()=>clock});
  assert.equal((await client.command('MEMBER_STATUS')).status,'active');
  mode='offline';clock+=86400000;
  assert.equal((await client.command('MEMBER_STATUS')).status,'offline');
  await client.requireFeature('shop_download');
  clock-=2*86400000;
  await assert.rejects(client.requireFeature('shop_download'),/无法连接/);
  clock+=2*86400000;mode='revoked';
  assert.equal((await client.command('MEMBER_STATUS')).status,'unlicensed');
  mode='offline';
  assert.equal((await client.command('MEMBER_STATUS')).reason,'无法连接授权服务，请稍后重试');
  await assert.rejects(client.requireFeature('shop_download'),/无法连接/);
});

test('服务端暂时错误保留离线授权，明确吊销才删除授权',async()=>{
  const keys=crypto.generateKeyPairSync('ed25519');
  const pub=keys.publicKey.export({type:'spki',format:'der'}).toString('base64url');
  const token=crypto.randomBytes(32).toString('base64url'), device=crypto.randomUUID();
  const sessionHash=crypto.createHash('sha256').update(token).digest('hex'), now=100000000;
  const raw=Buffer.from(JSON.stringify({version:1,user_id:'u',device_id:device,session_id:sessionHash,
    issued_at:now,expires_at:null,offline_until:now+86400000,features:['shop_download']}));
  const signed={kid:'v1',payload:raw.toString('base64url'),signature:crypto.sign(null,raw,keys.privateKey).toString('base64url')};
  const store=memoryStorage({huiSession:{token,userId:'u',deviceId:device,scope:'full'},huiDeviceId:device,huiSignedLicense:signed,huiLicenseClock:now});
  let status=503,body={error:'暂时不可用'};
  const client=createClient({storage:store,config:{apiOrigin:'https://example.com',publicKeys:{v1:pub}},now:()=>now,
    request:async()=>new Response(JSON.stringify(body),{status})});
  assert.equal((await client.command('MEMBER_STATUS')).status,'offline');
  status=200;body={status:'malformed'};
  await assert.rejects(client.command('MEMBER_STATUS'),/无效数据/);
  assert.deepEqual(store.data.huiSignedLicense,signed);
  body={status:'revoked'};
  assert.equal((await client.command('MEMBER_STATUS')).status,'unlicensed');
  assert.equal(store.data.huiSignedLicense,undefined);
});

test('设备管理会话过期后允许重新登录，短暂断网不丢失会话',async()=>{
  const device=crypto.randomUUID();
  const store=memoryStorage({huiDeviceId:device,huiSession:{token:'session',userId:'u',deviceId:device,scope:'device_management'},huiMemberOrder:{orderId:'old'}});
  let mode='offline';
  const client=createClient({storage:store,config:{apiOrigin:'https://example.com',publicKeys:{}},request:async()=>{
    if(mode==='offline') throw Error('network');
    return new Response(JSON.stringify({error:'会话无效或已过期'}),{status:401});
  }});
  assert.equal((await client.command('MEMBER_STATUS')).status,'device_management');
  assert.ok(store.data.huiSession);
  mode='expired';
  assert.equal((await client.command('MEMBER_STATUS')).status,'signed_out');
  assert.equal(store.data.huiSession,undefined);
  assert.equal(store.data.huiMemberOrder,undefined);
  store.data.huiSession={token:'session',userId:'u',deviceId:device,scope:'device_management'};
  await client.command('MEMBER_LOGOUT');
  assert.equal(store.data.huiSession,undefined,'服务端已失效的会话可清除本地状态');
});

test('未配置会员服务时不向任何域名发送邮箱',async()=>{
  let calls=0;
  const client=createClient({storage:memoryStorage(),config:{apiOrigin:'',publicKeys:{}},request:async()=>{calls++;}});
  await assert.rejects(client.command('MEMBER_SEND',{email:'user@example.com'}),/尚未配置/);
  assert.equal(calls,0);
});

test('发信服务异常时显示发信失败提示',async()=>{
  const client=createClient({storage:memoryStorage(),config:{apiOrigin:'https://example.com',publicKeys:{}},
    request:async()=>new Response('{}',{status:503})});
  await assert.rejects(client.command('MEMBER_SEND',{email:'user@example.com'}),/验证码发送失败/);
});
