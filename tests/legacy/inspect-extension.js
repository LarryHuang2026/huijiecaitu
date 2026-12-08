const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

(async () => {
  const profile = path.join(__dirname, 'chrome-profile-inspect');
  fs.rmSync(profile, { recursive: true, force: true });
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--disable-extensions-except=' + path.resolve(__dirname, '../..'),
      '--load-extension=' + path.resolve(__dirname, '../..'),
      '--no-first-run',
      '--no-default-browser-check',
      '--enable-logging=stderr',
      '--v=1'
    ]
  });
  await new Promise(r => setTimeout(r, 3000));
  console.log('serviceWorkers:', context.serviceWorkers().map(w => w.url()));
  const page = await context.newPage();
  page.on('console', msg => console.log('[page console]', msg.type(), msg.text()));
  page.on('pageerror', err => console.log('[page error]', err.message));
  await page.goto('chrome://extensions');
  await page.waitForTimeout(2000);
  console.log('pages:', context.pages().map(p => p.url()));
  const body = await page.locator('body').innerText().catch(() => '');
  console.log('body:', body.slice(0, 4000));
  const cards = await page.evaluate(() => {
    const out = [];
    function walk(node) {
      if (!node) return;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName === 'EXTENSION-ITEM') {
          out.push({ id: node.getAttribute('id'), text: node.innerText || '', html: node.outerHTML.slice(0, 1000) });
        }
        if (node.shadowRoot) walk(node.shadowRoot);
      }
      for (const child of node.children || []) walk(child);
    }
    walk(document.documentElement);
    return out;
  }).catch(e => [{ error: e.message }]);
  console.log('cards:', JSON.stringify(cards));
  await context.close();
})().catch(err => { console.error(err); process.exitCode = 1; });
