'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHttpMailer}=require('../src/providers/http-mail');

test('验证码邮件支持按产品配置名称，且默认名称保持兼容',async()=>{
  const original=globalThis.fetch, requests=[];
  globalThis.fetch=async (url,options)=>{requests.push(JSON.parse(options.body));return {ok:true};};
  try {
    const config={url:'https://mail.example.test/send',token:'test',from:'noreply@example.test'};
    await createHttpMailer(config).sendCode('user@example.test','123456');
    await createHttpMailer({...config,productName:'其他产品'}).sendCode('user@example.test','123456');
    assert.equal(requests[0].subject,'绘界采图登录验证码');
    assert.equal(requests[1].subject,'其他产品登录验证码');
    assert.throws(()=>createHttpMailer({...config,productName:'无效\n名称'}),/产品名称无效/);
  } finally {globalThis.fetch=original;}
});
