#!/usr/bin/env node
'use strict';
const fs=require('node:fs');

async function main() {
  const [command,...args]=process.argv.slice(2);
  const base=process.env.MEMBERSHIP_API_URL;
  const token=process.env.ADMIN_API_TOKEN;
  if(!base || !token) throw Error('请设置 MEMBERSHIP_API_URL 和 ADMIN_API_TOKEN');
  const url=new URL(base);
  if(url.protocol!=='https:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw Error('远程管理接口必须使用 HTTPS');
  const page=(path,tag,offset,limit)=>{
    const query=new URLSearchParams();
    if(tag) query.set('tag',tag);
    if(offset!==undefined) query.set('offset',offset);
    if(limit!==undefined) query.set('limit',limit);
    const value=query.toString();return path+(value?'?'+value:'');
  };
  const routes={
    users:()=>['GET',page('/api/admin/users',null,args[0],args[1])],
    licenses:()=>['GET',page('/api/admin/licenses',args[0],args[1],args[2])],
    pending:()=>['GET',page('/api/admin/grants/pending',args[0],args[1],args[2])],
    audit:()=>['GET',page('/api/admin/audit',null,args[0],args[1])],
    orders:()=>['GET',page('/api/admin/orders',null,args[0],args[1])],
    incidents:()=>['GET',page('/api/admin/payment-incidents',null,args[0],args[1])],
    'reconcile-order':()=>['POST','/api/admin/orders/'+encodeURIComponent(args[0])+'/reconcile','{}'],
    'close-order':()=>['POST','/api/admin/orders/'+encodeURIComponent(args[0])+'/close','{}'],
    grant:()=>['POST','/api/admin/grants',JSON.stringify({type:args[0],identifier:args[1],days:args[2]==='permanent'?null:Number(args[2]||365),note:args[3]||'',tag:args[4]||'',email:args[5]})],
    codes:()=>['POST','/api/admin/codes',JSON.stringify({count:Number(args[0]||1),days:args[1]==='permanent'?null:Number(args[1]||365),note:args[2]||'',tag:args[3]||''})],
    import:()=>['POST','/api/admin/grants/import',fs.readFileSync(args[0],'utf8'),'text/csv'],
    revoke:()=>['POST','/api/admin/licenses/'+encodeURIComponent(args[0])+'/revoke',JSON.stringify({note:args[1]||''})],
    'revoke-user':()=>['POST','/api/admin/users/'+encodeURIComponent(args[0])+'/revoke-all',JSON.stringify({note:args[1]||''})],
    'revoke-tag':()=>['POST','/api/admin/tags/'+encodeURIComponent(args[0])+'/revoke',JSON.stringify({note:args[1]||''})]
  };
  if(!Object.hasOwn(routes,command)) throw Error('命令：users、licenses、pending、audit、orders、incidents、reconcile-order、close-order、grant、codes、import、revoke、revoke-user、revoke-tag');
  const [method,path,body,contentType='application/json']=routes[command]();
  const response=await fetch(new URL(path,url),{method,headers:{authorization:'Bearer '+token,'content-type':contentType},body,redirect:'error'});
  const data=await response.json();
  if(!response.ok) throw Error(data.error||'管理请求失败');
  process.stdout.write(JSON.stringify(data,null,2)+'\n');
}
main().catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
