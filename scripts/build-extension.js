'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {zipSync}=require('../vendor/fflate');

const root=path.resolve(__dirname,'..');
const files=[
  'manifest.json','popup.html','popup.css','action-popup.css','popup.js','capture-ui.js',
  'manager.html','manager.js','manager-view.js','privacy.html',
  'core.js','list-core.js','list-products.js','list-content.js','list-worker.js',
  'shop-core.js','shop-page-controls.js','shop-content.js','shop-worker.js',
  'content.js','content.css','service-worker.js','state-store.js','workbook.js',
  'offscreen.html','offscreen.js','bitmap-worker.js','convert-worker.js',
  'license.js','membership-client.js','member-ui.js',
  'vendor/fflate.js','vendor/fflate.LICENSE','vendor/qrcode/qrcode.js','vendor/qrcode/LICENSE'
];
function build({origin,publicKey,keyId='v1',development=false}) {
  if(typeof origin!=='string' || !origin) throw Error('请设置 HUI_API_ORIGIN');
  const url=new URL(origin);
  if(url.username || url.password || url.pathname!=='/' || url.search || url.hash ||
     !(url.protocol==='https:' || development && url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))) {
    throw Error('生产服务地址必须是 HTTPS 来源；开发模式允许本机 HTTP');
  }
  if(typeof keyId!=='string' || !/^[A-Za-z0-9_-]{1,32}$/.test(keyId)) throw Error('公钥编号无效');
  if(typeof publicKey!=='string' || !/^[A-Za-z0-9_-]+$/.test(publicKey)) throw Error('请设置 Ed25519 SPKI 公钥');
  let key;
  try {key=crypto.createPublicKey({key:Buffer.from(publicKey,'base64url'),type:'spki',format:'der'});}
  catch {throw Error('公钥格式无效');}
  if(key.asymmetricKeyType!=='ed25519' || key.export({type:'spki',format:'der'}).toString('base64url')!==publicKey) throw Error('公钥必须是 Ed25519 SPKI');
  const data={};
  for(const file of files) {
    const full=path.join(root,file);
    if(!fs.lstatSync(full).isFile()) throw Error('发布文件无效：'+file);
    data[file]=new Uint8Array(fs.readFileSync(full));
  }
  const manifest=JSON.parse(Buffer.from(data['manifest.json']).toString('utf8'));
  if(!manifest.host_permissions?.some(permission=>permission==='<all_urls>' || permission===url.origin+'/*')) throw Error('扩展没有服务端来源权限');
  data['membership-config.js']=new TextEncoder().encode("'use strict';\nglobalThis.HuiMembershipConfig=Object.freeze("+JSON.stringify({
    apiOrigin:url.origin,publicKeys:{[keyId]:publicKey}
  })+");\n");
  return Buffer.from(zipSync(data,{level:6}));
}
if(require.main===module) {
  try {
    const output=process.argv[2];
    if(!output) throw Error('用法：node scripts/build-extension.js 输出.zip [--development]');
    const zip=build({origin:process.env.HUI_API_ORIGIN,publicKey:process.env.HUI_LICENSE_PUBLIC_KEY,
      keyId:process.env.HUI_LICENSE_KEY_ID || 'v1',development:process.argv.includes('--development')});
    fs.writeFileSync(output,zip,{flag:'wx',mode:0o600});
    console.log('扩展包已生成：'+path.resolve(output));
  } catch(error) {console.error(error.message);process.exitCode=1;}
}
module.exports={build};
