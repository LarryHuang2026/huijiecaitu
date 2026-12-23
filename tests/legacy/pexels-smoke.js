const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { suite } = require('./browser-harness');
(async () => {
  const t = suite();
  try {
    const h = await t.launch();
    console.log('已加载扩展：' + h.ext);
    await h.rpc('ENABLE',{enabled:true});
    const page = await h.context.newPage();
    await page.goto(process.env.PEXELS_URL || 'https://www.pexels.com/search/wall%20art/',{waitUntil:'domcontentloaded',timeout:45000});
    await page.locator('html.click-image-extension-on').waitFor({state:'attached'});
    const title = await page.title();
    console.log('页面：' + page.url() + ' · ' + title);
    const image = page.locator('a[href*="/photo/"] img[src*="images.pexels.com/photos/"]:visible').first();
    await image.waitFor({timeout:18000});
    await image.scrollIntoViewIfNeeded();
    const target = await image.evaluate(img => ({src:img.currentSrc || img.src, width:img.naturalWidth, height:img.naturalHeight}));
    const box = await image.boundingBox();
    assert.ok(box && box.width >= 40 && box.height >= 40);
    const before = page.url();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    const row = await t.wait(async () => (await h.rpc('GET')).state.items[0], 'Pexels 列表点图收藏', 10000);
    assert.equal(page.url(),before,'不得跳入详情');
    assert.equal(row.key, 'pexels:' + new URL(target.src).pathname.split('/')[2]);
    assert.equal(row.title ? row.titleSource : '',row.title ? '图片描述' : '');
    assert.deepEqual(fs.readdirSync(t.downloads),[]);
    await h.rpc('EDIT',{id:row.id,number:'PX-0001'});
    const created = await h.rpc('START',{ids:[row.id],mode:'image_title'});
    const done = await t.wait(async () => {
      const b = (await h.rpc('GET')).state.batches.find(x=>x.id===created.id);
      if (b.entries[0].status === 'failed' || b.exportError) throw Error(b.entries[0].error || b.exportError);
      return b.lastExport?.count === 1 && b;
    }, 'Pexels 图片与 Excel', 50000);
    const entry = done.entries[0];
    const dir = path.join(t.downloads,'绘界采图',done.folder);
    assert.ok(fs.existsSync(path.join(dir,path.basename(entry.path))));
    assert.ok(fs.existsSync(path.join(dir,path.basename(done.lastExport.path))));
    console.log(JSON.stringify({before,after:page.url(),target,title:row.title,number:entry.number,width:entry.width,height:entry.height,quality:entry.quality,files:fs.readdirSync(dir)},null,2));
  } finally { await t.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
