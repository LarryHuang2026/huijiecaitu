'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const unit=fs.readdirSync(__dirname).filter(f=>f.endsWith('.test.js')).map(f=>path.join('tests',f));
const browser=[
  ['membership-browser'],
  ['batch-browser'],['submission-browser'],['popup-browser'],['list-browser'],['large-list-browser'],['manager-pagination-browser'],
  ['shop-browser'],['shop-resume-browser'],['shop-resume-browser','--recorded'],['shop-resume-browser','--one-click'],['shop-visibility-browser'],
  ['shop-navigation-accounting-browser'],['workbook-disk-browser'],['workbook-timeout-browser'],['shop-frozen-browser'],['shop-wake-timeout-browser'],
  ['shop-refresh-browser'],['shop-recovery-browser'],['shop-more-gate-browser'],
  ['shop-reconnect-browser'],['shop-reconnect-browser','--legacy'],['shop-reconnect-browser','--message-loss'],
  ['shop-reconnect-browser','--execution-timeout'],
  ['shop-platform-browser'],['shop-tail-browser'],['shop-retained-browser'],['shop-ownership-browser'],
  ['shop-seller-evidence-browser'],['shop-performance-browser'],['resource-lifecycle-browser']
];
const scripts=fs.readdirSync(root).filter(f=>f.endsWith('.js'));
const tests=[...scripts.map(f=>['--check',f]),['--test',...unit],
  ...browser.map(([name,...args])=>[path.join('tests',name+'.js'),...args])];
const failures=[];
for(const args of tests) {
  const name=args.join(' ');
  console.log('\n[离线回归] '+name);
  const r=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit',timeout:240000});
  if(r.status!==0) { failures.push(name); if(r.error) console.error(r.error); }
}
console.log('\n通过 '+(tests.length-failures.length)+' / '+tests.length+' 组；不含真实站点。');
if(failures.length) { console.error('失败：\n'+failures.join('\n')); process.exitCode=1; }
