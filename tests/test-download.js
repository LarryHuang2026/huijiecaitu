const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('./node_modules/playwright-core');
(async () => {
  const root = __dirname;
  const server = http.createServer((req, res) => {
    const name = req.url === '/test.jpg' ? 'test.jpg' : req.url === '/detail.html' ? 'detail.html' : req.url === '/frame.html' ? 'frame.html' : 'test.html';
    const data = fs.readFileSync(path.join(root, name));
    res.writeHead(200, { 'Content-Type': name.endsWith('.jpg') ? 'image/jpeg' : 'text/html; charset=utf-8' });
    res.end(data);
  });
  await new Promise(resolve => server.listen(8765, '127.0.0.1', resolve));
  const profile = path.join(root, 'chrome-profile');
  const downloads = path.join(root, 'downloads');
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(downloads, { recursive: true, force: true });
  fs.mkdirSync(downloads, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    acceptDownloads: true,
    downloadsPath: downloads,
    args: ['--disable-extensions-except=' + path.resolve(__dirname, '..'), '--load-extension=' + path.resolve(__dirname, '..'), '--no-first-run', '--no-default-browser-check']
  });
  let workers = context.serviceWorkers();
  if (!workers.length) { await new Promise(r => setTimeout(r, 2000)); workers = context.serviceWorkers(); }
  if (!workers.length) throw new Error('service worker not loaded');
  const extensionId = new URL(workers[0].url()).host;
  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extensionId + '/popup.html');
  await popup.locator('#enabled').check();
  await popup.locator('input[name="mode"][value="image_only"]').check();
  await popup.close();
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:8765/test.html');
  await page.locator('#blank').click();
  await page.waitForTimeout(700);
  const filesAfterBlank = fs.readdirSync(downloads);
  await page.locator('#one').click();
  await page.waitForTimeout(1500);
  const urlAfterOne = page.url();
  await page.locator('#two').click();
  await page.waitForTimeout(2000);
  const urlAfterTwo = page.url();
  await page.goto('http://127.0.0.1:8765/detail.html');
  await page.locator('#detail-viewer').click();
  await page.waitForTimeout(1500);
  const urlAfterDetail = page.url();
  const frame = page.frameLocator('#detail-frame');
  await frame.locator('#frame-image').click();
  await page.waitForTimeout(1500);
  const urlAfterFrame = page.url();
  const files = fs.readdirSync(downloads);
  console.log(JSON.stringify({ extensionId, filesAfterBlank, files, urlAfterOne, urlAfterTwo, urlAfterDetail, urlAfterFrame }));
  await context.close();
  server.close();
  if (filesAfterBlank.length !== 0 || files.length < 4 || urlAfterOne !== 'http://127.0.0.1:8765/test.html' || urlAfterTwo !== 'http://127.0.0.1:8765/test.html' || urlAfterDetail !== 'http://127.0.0.1:8765/detail.html' || urlAfterFrame !== 'http://127.0.0.1:8765/detail.html') process.exitCode = 2;
})();

