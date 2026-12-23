(function(root) {
  'use strict';
  const SESSION='huiSession', DEVICE='huiDeviceId', LICENSE='huiSignedLicense', CLOCK='huiLicenseClock', ORDER='huiMemberOrder';
  function createClient({storage,config,request=fetch,now=()=>Date.now()}) {
    let serial=Promise.resolve();
    const locked=fn=>{
      const task=serial.then(fn);
      serial=task.catch(()=>{});
      return task;
    };
    async function call(path,{method='GET',token,body}={}) {
      if(!config.apiOrigin) throw Error('会员服务尚未配置，请联系管理员');
      let response;
      try {
        response=await request(new URL(path,config.apiOrigin),{
          method,headers:{...(token?{authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},
          body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(12000)
        });
      } catch {const error=Error('无法连接授权服务，请稍后重试');error.network=true;throw error;}
      if(response.status>=500) {
        const error=Error(path==='/api/auth/email/send'?'验证码发送失败，请稍后再试':'无法连接授权服务，请稍后重试');
        error.network=true;
        error.status=response.status;
        throw error;
      }
      let data;
      try {data=await response.json();} catch {throw Error('授权服务返回无效数据');}
      if(!response.ok) {
        const error=Error(data.error || '授权服务请求失败');
        error.status=response.status;
        throw error;
      }
      return data;
    }
    async function device() {
      let value=(await storage.get(DEVICE))[DEVICE];
      if(!value) {value=crypto.randomUUID();await storage.set({[DEVICE]:value});}
      return value;
    }
    async function hash(value) {
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
      return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
    }
    async function getSession() {
      const state=await storage.get(SESSION);
      return state[SESSION] || null;
    }
    async function verified(session,envelope,clock) {
      const id=await device();
      return HuiLicense.verify(envelope,{keys:config.publicKeys,userId:session.userId,
        deviceId:id,sessionHash:await hash(session.token),now:now(),lastSeen:clock||0});
    }
    async function refreshInternal() {
      const session=await getSession();
      if(!session || session.scope!=='full') throw Error('请先登录并绑定设备');
      const data=await call('/api/licenses/refresh',{method:'POST',token:session.token,body:{}});
      if(data.status==='revoked') {
        await storage.remove(LICENSE);
        return {status:'unlicensed'};
      }
      if(data.status!=='active' || !data.license) throw Error('授权服务返回无效数据');
      // Server time is signed. A successful authenticated refresh resolves
      // local clock rollback, while the signature still has to be valid.
      const check=await verified(session,data.license,0);
      if(!check.ok) {await storage.remove(LICENSE);throw Error(check.reason);}
      await storage.set({[LICENSE]:data.license,[CLOCK]:now()});
      return {status:'active',payload:check.payload,offlineDays:check.offlineDays};
    }
    async function statusInternal() {
      const session=await getSession(), id=await device();
      if(!session) return {status:'signed_out',deviceId:id};
      if(session.scope!=='full') {
        try {await call('/api/me',{token:session.token});}
        catch(error) {
          if(error.status===401) {
            await storage.remove([SESSION,LICENSE,CLOCK,ORDER]);
            return {status:'signed_out',deviceId:id};
          }
          if(!error.network) throw error;
        }
        return {status:'device_management',deviceId:id,userId:session.userId};
      }
      try {return {...await refreshInternal(),deviceId:id,userId:session.userId};}
      catch(error) {
        if(error.status===401) {
          await storage.remove([SESSION,LICENSE,CLOCK,ORDER]);
          return {status:'signed_out',deviceId:id};
        }
        if(!error.network) throw error;
        const state=await storage.get([LICENSE,CLOCK]);
        if(!state[LICENSE]) return {status:'unavailable',deviceId:id,reason:'无法连接授权服务，请稍后重试'};
        const check=await verified(session,state[LICENSE],state[CLOCK]);
        if(!check.ok) return {status:'unavailable',deviceId:id,reason:check.reason};
        await storage.set({[CLOCK]:Math.max(state[CLOCK]||0,now())});
        return {status:'offline',deviceId:id,userId:session.userId,payload:check.payload,offlineDays:check.offlineDays};
      }
    }
    async function operation(type,input={}) {
      if(type==='MEMBER_STATUS') return statusInternal();
      if(type==='MEMBER_SEND') return call('/api/auth/email/send',{method:'POST',body:{email:input.email}});
      if(type==='MEMBER_LOGIN') {
        const result=await call('/api/auth/email/verify',{method:'POST',body:{email:input.email,code:input.code,device_id:await device()}});
        await storage.set({[SESSION]:result});
        await storage.remove([LICENSE,CLOCK]);
        return {status:result.scope,deviceId:result.deviceId};
      }
      const session=await getSession();
      if(!session) throw Error('请先登录');
      if(type==='MEMBER_DELETE') {
        await call('/api/account',{method:'DELETE',token:session.token,body:{code:input.code}});
        await storage.remove([SESSION,LICENSE,CLOCK,ORDER]);
        return {};
      }
      if(type==='MEMBER_LOGOUT') {
        try {await call('/api/auth/logout',{method:'POST',token:session.token,body:{}});}
        catch(error) {if(error.status!==401) throw error;}
        await storage.remove([SESSION,LICENSE,CLOCK,ORDER]);
        return {};
      }
      if(type==='MEMBER_ME') return call('/api/me',{token:session.token});
      if(type==='MEMBER_DEVICES') return call('/api/devices',{token:session.token});
      if(type==='MEMBER_UNBIND') {
        const result=await call('/api/devices/'+encodeURIComponent(input.deviceId),{method:'DELETE',token:session.token});
        if(input.deviceId===session.deviceId && session.scope==='full') await storage.remove([SESSION,LICENSE,CLOCK,ORDER]);
        return result;
      }
      if(type==='MEMBER_BIND') {
        const result=await call('/api/devices/bind',{method:'POST',token:session.token,body:{}});
        await storage.set({[SESSION]:result});await storage.remove([LICENSE,CLOCK]);return {status:result.scope};
      }
      if(type==='MEMBER_ORDER') {
        const existing=(await call('/api/orders/active',{token:session.token})).order;
        if(existing) throw Error('已有未完成的支付订单，请继续支付或关闭');
        const result=await call('/api/orders',{method:'POST',token:session.token,body:{plan:'yearly_99',channel:input.channel}});
        await storage.set({[ORDER]:{orderId:result.orderId,userId:session.userId}});
        return result;
      }
      if(type==='MEMBER_PENDING_ORDER') {
        // Recover even when the original create-order response was lost.
        const result=(await call('/api/orders/active',{token:session.token})).order;
        if(result) await storage.set({[ORDER]:{orderId:result.order_id,userId:session.userId}});
        else await storage.remove(ORDER);
        return {order:result};
      }
      if(type==='MEMBER_ORDER_CLOSE') {
        const result=await call('/api/orders/'+encodeURIComponent(input.orderId)+'/close',{method:'POST',token:session.token,body:{}});
        const current=(await storage.get(ORDER))[ORDER];
        if(current?.orderId===input.orderId) await storage.remove(ORDER);
        return result;
      }
      if(type==='MEMBER_ORDER_RECONCILE') return call('/api/orders/'+encodeURIComponent(input.orderId)+'/reconcile',{method:'POST',token:session.token,body:{}});
      if(type==='MEMBER_ORDER_STATUS') return call('/api/orders/'+encodeURIComponent(input.orderId),{token:session.token});
      if(type==='MEMBER_REDEEM') {
        await call('/api/licenses/redeem',{method:'POST',token:session.token,body:{code:input.code}});
        return refreshInternal();
      }
      if(type==='MEMBER_REFRESH') return refreshInternal();
      throw Error('未知会员操作');
    }
    return {
      command:(type,input)=>locked(()=>operation(type,input)),
      requireFeature:name=>locked(async()=>{
        if(!config.apiOrigin) throw Error('会员服务尚未配置，暂不能使用整店下载');
        const state=await statusInternal(), base='无法连接授权服务，请稍后重试';
        if(!['active','offline'].includes(state.status)) {
          if(state.status==='unavailable') throw Error(base+(state.reason && state.reason!==base?'（'+state.reason+'）':''));
          if(state.status==='signed_out') throw Error('请登录后开通会员再使用整店下载');
          if(state.status==='device_management') throw Error('设备已达上限，请先解绑旧设备后使用整店下载');
          throw Error('请登录并开通会员后使用整店下载');
        }
        const session=await getSession(), saved=await storage.get([LICENSE,CLOCK]);
        return HuiLicense.requireFeature(name,saved[LICENSE],{keys:config.publicKeys,userId:session.userId,
          deviceId:await device(),sessionHash:await hash(session.token),now:now(),lastSeen:saved[CLOCK]||0});
      })
    };
  }
  root.HuiMembership={createClient};
  if(typeof module!=='undefined') module.exports={createClient};
})(globalThis);
