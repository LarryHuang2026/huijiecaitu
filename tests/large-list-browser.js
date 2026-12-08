const assert = require('node:assert/strict');
const { suite } = require('./browser-harness');
(async () => {
  const t = suite();
  try {
    const h = await t.launch();
    const start = performance.now();
    // Seed 1000 synthetic records directly; exercise the real UI, storage and numbering, not 1000 HTTP downloads.
    await h.worker.evaluate(async () => {
      const base = 'http://127.0.0.1:1/';
      const items = Array.from({length:1000},(_,i)=>{
        const preview = base + i + '.jpg';
        return { id:'test-'+i, key:preview, preview, candidates:[preview], pageUrl:base, number:'', title:i===999?'':'Title '+i };
      });
      await transaction(s=>{s.replaceItems(items);return changed();});
    });
    await h.ui.locator('#count').getByText('· 1000 张').waitFor();
    assert.equal(await h.ui.locator('#items tr').count(),48);
    await h.ui.locator('#prefix').fill('');
    await h.ui.getByRole('button',{name:'应用编号'}).click();
    const rows = await t.wait(async()=>{const a=(await h.rpc('GET')).state.items;return a[999]?.number==='01000'&&a;},'1000 条完成编号');
    for (let i=0;i<rows.length;i++) assert.equal(rows[i].number,String(i+1).padStart(5,'0'));
    await t.wait(async()=>await h.ui.getByRole('textbox',{name:'图片编号'}).first().inputValue()==='00001','编号刷新到管理页');
    await h.ui.locator('#missing').check();
    await h.ui.locator('#items tr').filter({has:h.ui.getByRole('textbox',{name:'图片编号'})}).waitFor();
    assert.equal(await h.ui.locator('#items tr').count(),1);
    assert.equal(await h.ui.getByRole('textbox',{name:'图片编号'}).inputValue(),'01000');
    await h.ui.locator('#missing').uncheck();
    await h.ui.locator('#select-all').check();
    await h.ui.getByRole('button',{name:'下载所选 1000 张'}).waitFor();
    console.log('1000 条真实管理页分页、持久化编号、缺标题筛选与跨页全选通过：'+Math.round(performance.now()-start)+' ms（不含启动浏览器）');
  } finally { await t.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
