const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const extension = path.resolve(__dirname,'..');
function suite({extraArgs=[],extensionPath=extension}={}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'hui-browser-'));
  const profile = path.join(root,'profile'), downloads = path.join(root,'downloads');
  const defaultProfile = path.join(profile,'Default');
  fs.mkdirSync(defaultProfile,{recursive:true}); fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(defaultProfile,'Preferences'), JSON.stringify({ download:{ default_directory:downloads, prompt_for_download:false, directory_upgrade:true } }));
  let context;
  const executable = process.env.HUI_BROWSER || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe');
  const branded = /^(chrome(?:\.exe)?|google chrome)$/i.test(path.basename(executable));
  async function launch() {
    context = await chromium.launchPersistentContext(profile,{
      executablePath: executable,
      headless:false, ignoreDefaultArgs:['--disable-extensions'], acceptDownloads:'internal-browser-default',
      args:[...(branded ? ['--enable-unsafe-extension-debugging'] : ['--disable-extensions-except='+extensionPath,'--load-extension='+extensionPath]),'--no-first-run','--no-default-browser-check',...extraArgs]
    });
    const cdp = await context.browser().newBrowserCDPSession();
    await cdp.send("Browser.setDownloadBehavior",{behavior:"default"});
    const installed = branded ? await cdp.send("Extensions.loadUnpacked",{path:extensionPath}) : null;
    await cdp.detach();
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{ timeout:10000 });
    const ext = 'chrome-extension://' + (installed?.id || new URL(worker.url()).host);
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
  async function close() { if(context) await context.close(); context=null; }
  return { root, downloads, launch, close, wait };
}
module.exports = {suite};


