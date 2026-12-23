'use strict';
(() => {
  const $=id=>document.getElementById(id);
  let state, order, orderOwner, pollTimer, wait=1500, deadline=0, restoring=false, qrValue='';
  const rpc=async(type,fields={})=>{
    const response=await chrome.runtime.sendMessage({type,...fields});
    if(!response?.ok) throw Error(response?.error || '操作失败');
    return response;
  };
  const showError=error=>{$('member-error').textContent=error.message;$('member-error').hidden=false;};
  function clearOrder() {
    clearTimeout(pollTimer);order=null;orderOwner=null;qrValue='';
    $('member-order').hidden=true;
    const canvas=$('member-qr');canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
  }
  const orderLabel=value=>({created:'正在确认订单',pending_payment:'等待支付',paid:'支付成功，正在开通',license_issued:'会员已开通',closed:'订单已关闭',refunded:'订单已退款'}[value] || '订单状态未知');
  const run=fn=>async event=>{
    const button=event.currentTarget;
    button.disabled=true;
    $('member-error').hidden=true;
    try {await fn();} catch(error) {showError(error);}
    finally {button.disabled=false;}
  };
  function describe(s) {
    if(typeof HuiMembershipConfig==='undefined' || !HuiMembershipConfig.apiOrigin) return '会员服务尚未配置，请联系管理员';
    if(s.status==='signed_out') return '登录后可购买或兑换整店下载会员';
    if(s.status==='device_management') return '设备已达上限，请先解绑旧设备';
    if(s.status==='unavailable') return s.reason || '无法连接授权服务，请稍后重试';
    if(s.status==='unlicensed' || s.status==='full') return '未开通会员 · 99 元 / 年';
    if(s.payload) {
      const kind=s.payload.plan==='admin_free'?'管理员免年费':'年费会员';
      const expiry=s.payload.expires_at===null?'永久有效':'有效至 '+new Date(s.payload.expires_at).toLocaleDateString('zh-CN');
      return kind+' · '+expiry+(s.status==='offline'?' · 离线剩余 '+s.offlineDays+' 天':'');
    }
    return '请刷新会员状态';
  }
  async function render() {
    state=await rpc('MEMBER_STATUS');
    if(state.status!=='signed_out') state.me=await rpc('MEMBER_ME').catch(()=>null);
    const userId=state.userId || state.me?.user_id;
    if(state.status==='signed_out' || orderOwner && userId && orderOwner!==userId) clearOrder();
    $('member-status').textContent=describe(state);
    const signed=state.status!=='signed_out';
    $('member-login').hidden=signed;
    $('member-account').hidden=!signed;
    $('member-purchase').hidden=!signed || state.status==='device_management';
    $('member-bind').hidden=state.status!=='device_management';
    $('member-refresh').hidden=state.status==='device_management';
    if(signed) {
      const devices=await rpc('MEMBER_DEVICES').catch(()=>({devices:[]}));
      const container=$('member-devices');container.replaceChildren();
      for(const device of devices.devices) {
        const row=document.createElement('div');
        const label=document.createElement('span');
        label.textContent='设备 '+device.device_id.slice(0,8)+(device.device_id===state.deviceId?'（当前）':'');
        const button=document.createElement('button');button.type='button';button.textContent='解绑';
        button.addEventListener('click',run(async()=>{await rpc('MEMBER_UNBIND',{deviceId:device.device_id});await render();}));
        row.append(label,button);container.append(row);
      }
    }
    if(signed && state.status!=='device_management' && !order && !restoring) {
      restoring=true;
      try {
        const pending=(await rpc('MEMBER_PENDING_ORDER')).order;
        if(pending && ['created','pending_payment','paid'].includes(pending.state)) {
          order={orderId:pending.order_id};
          orderOwner=userId;
          deadline=pending.expires_at || Date.now()+60000;
          if(pending.qr_content) drawQr(pending.qr_content);
          $('member-order').hidden=false;
          $('member-order-status').textContent=orderLabel(pending.state);
          clearTimeout(pollTimer);
          if(Date.now()<deadline) pollTimer=setTimeout(()=>checkOrder().catch(showError),wait);
        }
      } finally {restoring=false;}
    }
    return state;
  }
  function drawQr(text) {
    const qr=qrcode(0,'M');qr.addData(text);qr.make();
    const count=qr.getModuleCount(), scale=4, border=4, canvas=$('member-qr');
    canvas.width=canvas.height=(count+border*2)*scale;qrValue=text;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='#000';
    for(let y=0;y<count;y++) for(let x=0;x<count;x++) if(qr.isDark(y,x)) ctx.fillRect((x+border)*scale,(y+border)*scale,scale,scale);
  }
  async function checkOrder(reconcile=false) {
    if(!order) return;
    const current=order;
    try {await readOrder(reconcile);}
    catch(error) {
      if(order===current && Date.now()<deadline) {
        wait=Math.min(wait*1.5,12000);
        pollTimer=setTimeout(()=>checkOrder().catch(showError),wait);
      }
      throw error;
    }
  }
  async function readOrder(reconcile=false) {
    const current=order;
    let result=await rpc('MEMBER_ORDER_STATUS',{orderId:current.orderId});
    if(order!==current) return;
    if(result.state==='created' || reconcile && result.state==='pending_payment') result=await rpc('MEMBER_ORDER_RECONCILE',{orderId:current.orderId});
    if(order!==current) return;
    if(result.state==='pending_payment' && result.qr_content && result.qr_content!==qrValue) drawQr(result.qr_content);
    $('member-order-status').textContent=orderLabel(result.state);
    if(result.state==='license_issued') {
      clearTimeout(pollTimer);await rpc('MEMBER_PENDING_ORDER');if(order!==current) return;clearOrder();await render();return;
    }
    if(result.state==='pending_payment' && result.expires_at) deadline=result.expires_at;
    if(['closed','refunded'].includes(result.state)) {clearOrder();await render();return;}
    if(Date.now()>=deadline) {clearTimeout(pollTimer);return;}
    wait=Math.min(wait*1.5,12000);
    pollTimer=setTimeout(()=>checkOrder().catch(showError),wait);
  }
  async function purchase(channel) {
    if(order) throw Error('已有未完成的支付订单，请继续支付或关闭');
    clearTimeout(pollTimer);
    try {order=await rpc('MEMBER_ORDER',{channel});}
    catch(error) {
      // A timed-out response can still have created an order at the gateway.
      // Recover it before allowing the user to try creating another one.
      await render().catch(()=>{});
      if(order) return;
      throw error;
    }
    orderOwner=state.userId || state.me?.user_id;
    deadline=order.expiresAt;wait=1500;
    drawQr(order.qrContent);
    $('member-order').hidden=false;
    $('member-order-status').textContent='请扫码支付';
    pollTimer=setTimeout(()=>checkOrder().catch(showError),wait);
  }
  $('member-send').onclick=run(async()=>{
    const email=$('member-email').value.trim().toLowerCase();
    await rpc('MEMBER_SEND',{email});
    await chrome.storage.session.set({huiEmailDraft:{email,at:Date.now()}});
  });
  $('member-login-button').onclick=run(async()=>{
    await rpc('MEMBER_LOGIN',{email:$('member-email').value,code:$('member-code').value});
    $('member-code').value='';await chrome.storage.session.remove('huiEmailDraft');await render();
  });
  $('member-alipay').onclick=run(()=>purchase('alipay'));
  $('member-wechat').onclick=run(()=>purchase('wechat'));
  $('member-order-close').onclick=run(async()=>{
    if(!order) return;
    await rpc('MEMBER_ORDER_CLOSE',{orderId:order.orderId});
    clearOrder();await render();
  });
  $('member-order-refresh').onclick=run(async()=>{clearTimeout(pollTimer);await checkOrder(true);});
  $('member-redeem').onclick=run(async()=>{await rpc('MEMBER_REDEEM',{code:$('member-redeem-code').value.trim()});$('member-redeem-code').value='';await render();});
  $('member-bind').onclick=run(async()=>{await rpc('MEMBER_BIND');await render();});
  $('member-copy').onclick=run(()=>navigator.clipboard.writeText(state.deviceId));
  $('member-refresh').onclick=run(async()=>{await rpc('MEMBER_REFRESH');await render();});
  $('member-delete-send').onclick=run(()=>rpc('MEMBER_SEND',{email:state.me?.email}));
  $('member-delete').onclick=run(async()=>{
    const button=$('member-delete');
    if(button.dataset.confirm!=='yes') {
      button.dataset.confirm='yes';button.textContent='再次点击确认注销';
      setTimeout(()=>{button.dataset.confirm='';button.textContent='注销账号';},30000);
      return;
    }
    try {await rpc('MEMBER_DELETE',{code:$('member-delete-code').value});$('member-delete-code').value='';await render();}
    finally {button.dataset.confirm='';button.textContent='注销账号';}
  });
  $('member-logout').onclick=run(async()=>{await rpc('MEMBER_LOGOUT');clearOrder();await render();});
  $('member-panel').addEventListener('toggle',()=>{if($('member-panel').open) render().catch(showError);});
  window.addEventListener('unload',()=>clearTimeout(pollTimer));
  chrome.storage.session.get('huiEmailDraft').then(({huiEmailDraft})=>{
    if(huiEmailDraft && Date.now()-huiEmailDraft.at<600000 && !$('member-email').value) $('member-email').value=huiEmailDraft.email;
    else if(huiEmailDraft && Date.now()-huiEmailDraft.at>=600000) chrome.storage.session.remove('huiEmailDraft');
  }).catch(()=>{});
  if(location.hash==='#member') $('member-panel').open=true;
  render().catch(showError);
})();
