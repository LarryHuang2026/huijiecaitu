'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const net=require('node:net');
const {start}=require('../src/index');

test('服务可健康检查并安全关闭数据库',async()=>{
  const reserve=net.createServer();
  await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));
  const port=reserve.address().port;
  await new Promise(resolve=>reserve.close(resolve));
  const {privateKey}=crypto.generateKeyPairSync('ed25519');
  const service=start({PORT:String(port),SQLITE_PATH:':memory:',AUTH_HMAC_SECRET:'a'.repeat(32),GRANT_HMAC_SECRET:'b'.repeat(32),
    ADMIN_API_TOKEN:'c'.repeat(32),MOCK_PAYMENT_SECRET:'d'.repeat(32),LICENSE_PRIVATE_KEY:privateKey.export({type:'pkcs8',format:'pem'})});
  try {
    if(!service.server.listening) await new Promise(resolve=>service.server.once('listening',resolve));
    assert.equal((await fetch('http://127.0.0.1:'+port+'/healthz')).status,200);
  } finally {await service.shutdown();}
  assert.throws(()=>service.db.prepare('SELECT 1'),/closed|open/i);
  await service.shutdown();
});
