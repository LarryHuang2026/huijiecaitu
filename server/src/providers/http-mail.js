'use strict';

function createHttpMailer({url, token, from, productName='绘界采图'}) {
  if (!url || !token || !from || new URL(url).protocol !== 'https:') throw Error('邮件服务配置无效');
  if(typeof productName!=='string' || !productName.trim() || productName.length>80 || /[\r\n]/.test(productName)) throw Error('邮件产品名称无效');
  return {
    async sendCode(email, code) {
      const response = await fetch(url, {
        method:'POST',
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        body:JSON.stringify({from,to:email,subject:productName.trim()+'登录验证码',text:'您的验证码是 '+code+'，10 分钟内有效。'}),
        signal:AbortSignal.timeout(10000),
        redirect:'error'
      });
      if(!response.ok) throw Error('验证码发送失败，请稍后再试');
    }
  };
}
module.exports={createHttpMailer};
