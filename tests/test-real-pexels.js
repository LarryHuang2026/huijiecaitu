const fs = require('fs');
const path = require('path');
const { chromium } = require('./node_modules/playwright-core');

const url = process.env.PEXELS_URL || 'https://www.pexels.com/search/wall%20art/';
const extensionPath = path.resolve(__dirname, '..');
const profile = path.join(__dirname, 'pexels-profile');
const downloads = path.join(__dirname, 'pexels-downloads');
const browserName = String(process.env.PEXELS_BROWSER || 'chrome').toLowerCase();
const executablePath = browserName === 'edge'
  ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  : 'C:/Program Files/Google/Chrome/Application/chrome.exe';

(async () => {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(downloads, { recursive: true, force: true });
  fs.mkdirSync(downloads, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    acceptDownloads: true,
    downloadsPath: downloads,
    args: ['--disable-extensions-except=' + extensionPath, '--load-extension=' + extensionPath, '--no-first-run', '--no-default-browser-check']
  });
  let workers = context.serviceWorkers();
  if (!workers.length) { await new Promise(r => setTimeout(r, 2500)); workers = context.serviceWorkers(); }
  if (!workers.length) throw new Error('service worker not loaded in ' + browserName + '; use PEXELS_BROWSER=edge for the automated test or load the extension manually in Chrome');
  const extensionId = new URL(workers[0].url()).host;
  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extensionId + '/popup.html');
  await popup.locator('#enabled').check();
  await popup.locator('input[name="mode"][value="image_only"]').check();
  await popup.close();
  const page = await context.newPage();
  page.on('console', m => console.log('[console]', m.type(), m.text()));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(12000);
  const info = await page.evaluate(() => ({ url: location.href, title: document.title, images: Array.from(document.images).map((img, index) => { const r = img.getBoundingClientRect(); return { index, src: img.currentSrc || img.src, w: r.width, h: r.height, nw: img.naturalWidth, nh: img.naturalHeight, visible: r.width > 40 && r.height > 40 }; }).filter(x => x.visible && x.nw > 0).slice(0, 20) }));
  console.log('[page]', JSON.stringify(info));
  if (!info.images.length) throw new Error('Pexels page did not expose a visible image; page may require login or anti-bot verification');
  const before = page.url();
  const t = info.images[0];
  const matchIndex = await page.locator('img').evaluateAll((imgs, src) => imgs.findIndex(img => img.currentSrc === src), t.src);
  if (matchIndex < 0) throw new Error('The selected Pexels image changed before click');
  await page.locator('img').nth(matchIndex).click({ position: { x: Math.max(1, t.w / 2), y: Math.max(1, t.h / 2) }, timeout: 15000 });
  await page.waitForTimeout(5000);
  const files = fs.readdirSync(downloads);
  const diagnostic = await context.newPage();
  await diagnostic.goto('chrome-extension://' + extensionId + '/popup.html');
  const stored = await diagnostic.evaluate(() => new Promise(resolve => chrome.storage.local.get(null, resolve)));
  console.log(JSON.stringify({ browser: browserName, extensionId, before, after: page.url(), files, target: t, stored }, null, 2));
  await diagnostic.close();
  await context.close();
  if (!files.length || page.url() !== before) process.exitCode = 2;
})().catch(e => { console.error(e.stack || e); process.exitCode = 1; });
