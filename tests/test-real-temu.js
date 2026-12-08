const fs = require('fs');
const path = require('path');
const { chromium } = require('./node_modules/playwright-core');

const searchUrl = process.env.TEMU_URL || 'https://www.temu.com/search_result.html?search_key=wall%20art';
const extensionPath = path.resolve(__dirname, '..');
const profile = path.join(__dirname, 'real-profile');
const downloads = path.join(__dirname, 'real-downloads');

(async () => {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(downloads, { recursive: true, force: true });
  fs.mkdirSync(downloads, { recursive: true });

  const context = await chromium.launchPersistentContext(profile, {
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    acceptDownloads: true,
    downloadsPath: downloads,
    args: [
      '--disable-extensions-except=' + extensionPath,
      '--load-extension=' + extensionPath,
      '--no-first-run',
      '--no-default-browser-check'
    ]
  });

  let workers = context.serviceWorkers();
  if (!workers.length) { await new Promise(r => setTimeout(r, 2500)); workers = context.serviceWorkers(); }
  if (!workers.length) throw new Error('service worker not loaded');
  const extensionId = new URL(workers[0].url()).host;

  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extensionId + '/popup.html');
  await popup.locator('#enabled').check();
  await popup.locator('input[name="mode"][value="image_only"]').check();
  await popup.close();

  const page = await context.newPage();
  page.on('console', msg => console.log('[page console]', msg.type(), msg.text()));
  page.on('pageerror', error => console.log('[page error]', error.message));
  await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(10000);

  const pageInfo = await page.evaluate(() => ({
    title: document.title,
    url: location.href,
    imageCount: document.images.length,
    links: Array.from(document.querySelectorAll('a[href]')).map(a => a.href).filter(h => /temu\.com/i.test(h)).slice(0, 30)
  }));
  console.log('[search]', JSON.stringify(pageInfo));

  let detailUrl = pageInfo.links.find(h => /\.html(?:[?#]|$)/i.test(h) && !/search_result|signin|login|cart/i.test(h));
  if (detailUrl) {
    await page.goto(detailUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(10000);
  }

  const before = page.url();
  const imageInfo = await page.evaluate(() => Array.from(document.images).map((img, index) => {
    const r = img.getBoundingClientRect();
    return { index, src: img.currentSrc || img.src, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, width: r.width, height: r.height, visible: r.width > 30 && r.height > 30 && getComputedStyle(img).visibility !== 'hidden' };
  }).filter(x => x.visible && x.naturalWidth > 0).sort((a, b) => (b.width * b.height) - (a.width * a.height)).slice(0, 10));
  console.log('[detail]', JSON.stringify({ url: before, title: await page.title(), detailUrl: detailUrl || null, images: imageInfo }));
  if (!imageInfo.length) throw new Error('实际 Temu 页面没有找到可点击图片；可能触发了验证页或页面结构不同');

  const target = imageInfo[0];
  await page.locator('img').nth(target.index).click({ position: { x: Math.max(1, target.width / 2), y: Math.max(1, target.height / 2) }, timeout: 15000 });
  await page.waitForTimeout(5000);
  const after = page.url();
  const files = fs.readdirSync(downloads);
  console.log(JSON.stringify({ extensionId, before, after, downloadCount: files.length, files, target }));
  await context.close();
  if (files.length < 1 || after !== before) process.exitCode = 2;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
