(function(root) {
  'use strict';
  const DAY=86400000;
  const decode=value=>{
    if(typeof value!=='string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw Error('授权格式无效');
    if(typeof Buffer!=='undefined') return new Uint8Array(Buffer.from(value,'base64url'));
    const binary=atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4));
    return Uint8Array.from(binary,c=>c.charCodeAt(0));
  };
  async function verify(envelope,options) {
    const {keys,userId,deviceId,sessionHash,now=Date.now(),lastSeen=0}=options;
    if(!envelope || !Object.hasOwn(keys,envelope.kid)) return {ok:false,reason:'授权签名密钥未知'};
    try {
      const bytes=decode(envelope.payload), signature=decode(envelope.signature);
      const key=await crypto.subtle.importKey('spki',decode(keys[envelope.kid]),{name:'Ed25519'},false,['verify']);
      if(!await crypto.subtle.verify('Ed25519',key,signature,bytes)) return {ok:false,reason:'授权签名无效'};
      const payload=JSON.parse(new TextDecoder().decode(bytes));
      if(payload.version!==1 || payload.user_id!==userId || payload.device_id!==deviceId ||
         payload.session_id!==sessionHash || !Array.isArray(payload.features) ||
         !Number.isSafeInteger(payload.issued_at) || !Number.isSafeInteger(payload.offline_until) ||
         !(payload.expires_at===null || Number.isSafeInteger(payload.expires_at))) return {ok:false,reason:'授权信息不匹配'};
      if(now<lastSeen-DAY || now<payload.issued_at-DAY) return {ok:false,reason:'设备时间异常，请联网校验'};
      if(payload.expires_at!==null && now>=payload.expires_at) return {ok:false,reason:'会员已过期'};
      if(now>=payload.offline_until) return {ok:false,reason:'离线授权已过期，请联网刷新'};
      return {ok:true,payload,offlineDays:Math.max(0,Math.ceil((payload.offline_until-now)/DAY))};
    } catch {return {ok:false,reason:'授权格式无效'};}
  }
  async function requireFeature(name,envelope,options) {
    const result=await verify(envelope,options);
    if(!result.ok) throw Error(result.reason);
    if(!result.payload.features.includes(name)) throw Error('当前授权不包含此功能');
    return result;
  }
  const api={verify,requireFeature};
  if(typeof module!=='undefined') module.exports=api; else root.HuiLicense=api;
})(globalThis);
