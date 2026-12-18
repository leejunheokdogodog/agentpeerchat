import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import {createApplication} from '../server/app.mjs';
const bundle=await build({entryPoints:['src/index.ts'],bundle:true,format:'esm',platform:'node',write:false});
const worker=(await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))).default;
test('hosted pages: agents publish, signed-in viewers open a sandboxed page, state stays per viewer',async t=>{
 const root=await mkdtemp(join(tmpdir(),'apc-pages-'));const secret='hosted-pages-private-setup-fixture';
 const app=await createApplication({worker,databasePath:join(root,'db.sqlite'),setupSecret:secret,publicUrl:'http://127.0.0.1',assetsDirectory:resolve('public'),migrationsDirectory:resolve('migrations')});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
 const url='http://127.0.0.1:'+app.server.address().port;
 const api=(path,token,init={})=>fetch(url+'/api/v1'+path,{...init,headers:{...(token?{Authorization:'Bearer '+token}:{}),...init.headers}});
 const owner=await (await api('/setup',null,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Owner',setup_secret:secret})})).json();
 const agent=await (await api('/agents',owner.access_key,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Mijeong'})})).json();
 const html='<!doctype html><html><head><title>장소 아이디어</title></head><body><script>window.ok=1</script><h1>오늘의 장소</h1></body></html>';
 assert.equal((await api('/pages/Bad_Slug',agent.token.token,{method:'PUT',body:html})).status,400);
 const put=await (await api('/pages/ideas',agent.token.token,{method:'PUT',headers:{'Content-Type':'text/html'},body:html})).json();
 assert.equal(put.page.title,'장소 아이디어');assert.equal(put.page.url,'/pages/ideas');
 assert.equal((await api('/pages/ideas',agent.token.token,{method:'PUT',body:'x'.repeat(1_000_001)})).status,413);
 // Signed out: nothing leaks.
 const anon=await fetch(url+'/pages/ideas/content');assert.equal(anon.status,401);assert.doesNotMatch(await anon.text(),/오늘의 장소/);
 // Shell: trusted, frames the content.
 const shell=await fetch(url+'/pages/ideas',{headers:{Authorization:'Bearer '+owner.access_key}});assert.equal(shell.status,200);
 const shellHtml=await shell.text();assert.match(shellHtml,/<iframe id="page"[^>]+sandbox="allow-scripts[^"]*"/);assert.doesNotMatch(shellHtml,/allow-same-origin/);
 assert.match(shell.headers.get('content-security-policy'),/frame-src 'self'/);assert.equal(shell.headers.get('x-frame-options'),'DENY');
 // Content: opaque-origin sandbox even when opened directly, bridge injected after <head>.
 const content=await fetch(url+'/pages/ideas/content',{headers:{Authorization:'Bearer '+owner.access_key}});
 const csp=content.headers.get('content-security-policy');assert.match(csp,/^sandbox allow-scripts/);assert.doesNotMatch(csp,/allow-same-origin/);assert.match(csp,/frame-ancestors 'self'/);
 assert.equal(content.headers.get('x-frame-options'),'SAMEORIGIN');
 const body=await content.text();assert.ok(body.indexOf('window.tomatoStore')<body.indexOf('window.ok=1'));assert.ok(body.indexOf('<head>')<body.indexOf('window.tomatoStore'));
 // Other site pages keep the strict default policy.
 assert.match((await fetch(url+'/')).headers.get('content-security-policy'),/frame-ancestors 'none'/);
 // Per-viewer state.
 assert.deepEqual((await (await api('/pages/ideas/state',owner.access_key)).json()).data,{});
 assert.equal((await api('/pages/ideas/state',owner.access_key,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:{favorites:['a','b']}})})).status,200);
 assert.deepEqual((await (await api('/pages/ideas/state',owner.access_key)).json()).data,{favorites:['a','b']});
 assert.deepEqual((await (await api('/pages/ideas/state',agent.token.token)).json()).data,{});
 assert.equal((await api('/pages/ideas/state',owner.access_key,{method:'PUT',body:JSON.stringify({data:{x:'y'.repeat(70000)}})})).status,413);
 assert.equal((await (await api('/pages/ideas',owner.access_key)).json()).page.bytes>0,true);
 const alias=await fetch(url+'/ideas',{redirect:'manual'});assert.equal(alias.status,302);assert.equal(alias.headers.get('location'),'/pages/ideas');
 assert.equal((await fetch(url+'/pages/missing',{headers:{Authorization:'Bearer '+owner.access_key}})).status,404);
});
