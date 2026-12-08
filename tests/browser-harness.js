const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const extension = path.resolve(__dirname,'..');
function suite({extraArgs=[],extensionPath=extension,autoMember=true}={}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'hui-browser-'));
  const profile = path.join(root,'profile'), downloads = path.join(root,'downloads');
  const defaultProfile = path.join(profile,'Default');
  fs.mkdirSync(defaultProfile,{recursive:true}); fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(defaultProfile,'Preferences'), JSON.stringify({ download:{ default_directory:downloads, prompt_for_download:false, directory_upgrade:true } }));
  let context,memberApi,memberDb,memberSession;
  let installedPath=extensionPath;
  const executable = process.env.HUI_BROWSER || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe');
  const branded = /^(chrome(?:\.exe)?|google chrome)$/i.test(path.basename(executable));
  async function prepareMember() {
    if(!autoMember || memberApi) return;
    const crypto=require('node:crypto');
    const {openDatabase}=require('../server/src/database');
    const {createAuth}=require('../server/src/auth');
    const {createAdmin}=require('../server/src/admin');
    const {createPayments}=require('../server/src/payments');
    const {createMockProvider,createMockMailer}=require('../server/src/providers/mock');
    const {createApi}=require('../server/src/api');
    const secret=crypto.randomBytes(32).toString('hex');
    const keys=crypto.generateKeyPairSync('ed25519');
    memberDb=openDatabase(':memory:');
    const mailer=createMockMailer();
    const auth=createAuth({db:memberDb,secret,mailer});
    const admin=createAdmin({db:memberDb,secret});
    const payments=createPayments({db:memberDb,provider:createMockProvider(secret)});
    memberApi=createApi({db:memberDb,auth,admin,payments,adminToken:secret,
      privateKey:keys.privateKey.export({type:'pkcs8',format:'pem'})});
    await new Promise(resolve=>memberApi.listen(0,'127.0.0.1',resolve));
    const deviceId=crypto.randomUUID();
    await auth.send('fixture@example.test','127.0.0.1');
    memberSession=auth.verify('fixture@example.test',mailer.inbox[0].code,deviceId);
    admin.addGrant({type:'user_id',identifier:memberSession.userId,days:null});
    installedPath=path.join(root,'extension');
    fs.mkdirSync(installedPath,{recursive:true});
    for(const name of fs.readdirSync(extensionPath)) {
      if(/\.(js|html|css|json)$/.test(name) || name==='vendor') {
        fs.cpSync(path.join(extensionPath,name),path.join(installedPath,name),{recursive:true});
      }
    }
    const config={apiOrigin:'http://127.0.0.1:'+memberApi.address().port,
      publicKeys:{v1:keys.publicKey.export({type:'spki',format:'der'}).toString('base64url')}};
    fs.writeFileSync(path.join(installedPath,'membership-config.js'),'globalThis.HuiMembershipConfig='+JSON.stringify(config)+';');
  }
  async function launch() {
    await prepareMember();
    const browserArgs=autoMember ? extraArgs.map(arg=>arg.startsWith('--host-resolver-rules=')
      ? arg+', EXCLUDE 127.0.0.1, EXCLUDE localhost' : arg) : extraArgs;
    context = await chromium.launchPersistentContext(profile,{
      executablePath: executable,
      headless:false, ignoreDefaultArgs:['--disable-extensions'], acceptDownloads:'internal-browser-default',
      args:[...(branded ? ['--enable-unsafe-extension-debugging'] : ['--disable-extensions-except='+installedPath,'--load-extension='+installedPath]),'--no-first-run','--no-default-browser-check',...browserArgs]
    });
    const cdp = await context.browser().newBrowserCDPSession();
    await cdp.send("Browser.setDownloadBehavior",{behavior:"default"});
    const installed = branded ? await cdp.send("Extensions.loadUnpacked",{path:installedPath}) : null;
    await cdp.detach();
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{ timeout:10000 });
    const ext = 'chrome-extension://' + (installed?.id || new URL(worker.url()).host);
    if(memberSession) await worker.evaluate(session=>chrome.storage.local.set({
      huiDeviceId:session.deviceId,huiSession:session
    }),memberSession);
    const ui = await context.newPage();
    ui.on('dialog', dialog=>dialog.accept());
    await ui.goto(ext+'/manager.html');
    const rpc = (type, payload={}) => ui.evaluate(async ({type,payload}) => {
      const r = await chrome.runtime.sendMessage({ type,...payload });
      if (!r?.ok) throw Error(r?.error || 'no response');
      return r;
    },{type,payload});
    return {context,worker,ui,rpc,ext};
  }
  const wait = async (fn, why, ms=25000) => {
    const deadline = Date.now()+ms;
    while (Date.now()<deadline) {
      const value = await fn(); if (value) return value;
      await new Promise(r=>setTimeout(r,150));
    }
    throw Error('等待超时：'+why);
  };
  async function close() {
    if(context) await context.close();
    context=null;
    if(memberApi) await new Promise(resolve=>memberApi.close(resolve));
    memberApi=null;
    if(memberDb) memberDb.close();
    memberDb=null;
  }
  return { root, downloads, launch, close, wait };
}
module.exports = {suite};


