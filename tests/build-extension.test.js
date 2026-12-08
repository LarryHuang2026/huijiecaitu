'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {unzipSync}=require('../vendor/fflate');
const {build}=require('../scripts/build-extension');

test('扩展发布包只包含白名单文件和有效公钥配置',()=>{
  const {publicKey}=crypto.generateKeyPairSync('ed25519');
  const key=publicKey.export({type:'spki',format:'der'}).toString('base64url');
  assert.throws(()=>build({origin:'http://example.com',publicKey:key}),/HTTPS/);
  assert.throws(()=>build({origin:'https://example.com',publicKey:'invalid'}),/公钥/);
  const files=unzipSync(build({origin:'https://example.com',publicKey:key}));
  assert.ok(files['manifest.json'] && files['membership-config.js'] && files['vendor/qrcode/LICENSE']);
  for(const [name,content] of Object.entries(files)) {
    if(!name.endsWith('.html')) continue;
    const html=Buffer.from(content).toString();
    for(const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
      assert.ok(files[match[1]],name+' 引用的脚本未打包：'+match[1]);
    }
  }
  assert.ok(!Object.keys(files).some(name=>/^(server|tests|node_modules|scripts)\//.test(name)));
  const config=Buffer.from(files['membership-config.js']).toString();
  assert.ok(config.includes(key));
  assert.ok(!config.includes('PRIVATE KEY'));
});
