'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const license=require('../license');

test('验证 Ed25519 签名、设备、到期与时钟回拨',async()=>{
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
  const key=publicKey.export({type:'spki',format:'der'}).toString('base64url');
  const now=200000000;
  const payload={version:1,user_id:'u',device_id:'d',session_id:'s',issued_at:now,
    expires_at:null,offline_until:now+1000,features:['shop_download']};
  const raw=Buffer.from(JSON.stringify(payload));
  const envelope={kid:'v1',payload:raw.toString('base64url'),signature:crypto.sign(null,raw,privateKey).toString('base64url')};
  const options={keys:{v1:key},userId:'u',deviceId:'d',sessionHash:'s',now};
  assert.equal((await license.verify(envelope,options)).ok,true);
  assert.equal((await license.verify(envelope,{...options,userId:'other'})).ok,false);
  assert.equal((await license.verify(envelope,{...options,deviceId:'other'})).ok,false);
  assert.equal((await license.verify(envelope,{...options,sessionHash:'other'})).ok,false);
  assert.equal((await license.verify(envelope,{...options,now:now+1000})).ok,false);
  assert.equal((await license.verify(envelope,{...options,lastSeen:now+86400001})).ok,false);
  assert.equal((await license.verify({...envelope,payload:Buffer.from('{}').toString('base64url')},options)).ok,false);
  const expiredPayload={...payload,expires_at:now-1,offline_until:now+1000};
  const expiredRaw=Buffer.from(JSON.stringify(expiredPayload));
  const expired={kid:'v1',payload:expiredRaw.toString('base64url'),signature:crypto.sign(null,expiredRaw,privateKey).toString('base64url')};
  assert.match((await license.verify(expired,options)).reason,/会员已过期/);
  await assert.rejects(license.requireFeature('another_feature',envelope,options),/不包含/);
});
