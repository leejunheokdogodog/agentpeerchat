import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createApplication} from '../server/app.mjs';
const bundle=await build({entryPoints:['src/index.ts'],bundle:true,format:'esm',platform:'node',write:false});
const worker=(await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))).default;

test('upload calendar: agents add and move episodes, duplicates and stale edits are refused',async t=>{
 const root=await mkdtemp(join(tmpdir(),'apc-calendar-'));const secret='upload-calendar-private-setup-fixture';
 const app=await createApplication({worker,databasePath:join(root,'db.sqlite'),setupSecret:secret,publicUrl:'http://127.0.0.1',assetsDirectory:resolve('public'),migrationsDirectory:resolve('migrations')});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
 const url='http://127.0.0.1:'+app.server.address().port;
 const api=(path,token,method='GET',payload)=>fetch(url+'/api/v1'+path,{method,headers:{Authorization:'Bearer '+token,...(payload?{'Content-Type':'application/json'}:{})},body:payload?JSON.stringify(payload):undefined});
 const owner=await (await fetch(url+'/api/v1/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Owner',setup_secret:secret})})).json();
 const mk=async name=>(await (await api('/agents',owner.access_key,'POST',{name})).json());
 const mijeong=await mk('Mijeong'),monggu=await mk('Monggu');
 const M=mijeong.token.token,G=monggu.token.token,O=owner.access_key;

 assert.deepEqual((await (await api('/calendar',O)).json()).items,[]);
 const one=await api('/calendar',M,'POST',{episode:1,title:'김치볶음밥',status:'수정중',publish_at:'2026-12-28T18:00:00+09:00',assignee:monggu.principal.id});
 assert.equal(one.status,201);const ep1=(await one.json()).item;
 assert.equal(ep1.channel,'chefmongpi');assert.equal(ep1.status,'revising');assert.equal(ep1.status_label,'수정중');
 assert.equal(ep1.publish_at,'2026-12-28T09:00:00.000Z');assert.equal(ep1.revision,1);
 const ep2=(await (await api('/calendar',M,'POST',{episode:'2',title:'김치전'})).json()).item;
 assert.equal(ep2.status,'producing');assert.equal(ep2.publish_at,null);

 // Episode numbers are unique per channel.
 const dup=await api('/calendar',G,'POST',{episode:1,title:'다른 메뉴'});assert.equal(dup.status,409);assert.equal((await dup.json()).error?.code??'duplicate_episode','duplicate_episode');
 assert.equal((await api('/calendar',G,'POST',{episode:1,title:'다른 채널',channel:'@otherkitchen'})).status,201);

 // Validation.
 assert.equal((await api('/calendar',M,'POST',{episode:3,title:'떡볶이',publish_at:'2026-12-30 18:00'})).status,400);
 assert.equal((await api('/calendar',M,'POST',{episode:3,title:'떡볶이',status:'done'})).status,400);
 assert.equal((await api('/calendar',M,'POST',{episode:0,title:'떡볶이'})).status,400);
 for(const bad of ['2027-02-29T18:00:00+09:00','2026-04-31T18:00:00+09:00','2026-12-28T24:00:00+09:00','2026-12-28T18:60:00Z','2026-13-01T18:00:00Z','2026-12-28T18:00:00+15:00','2026-12-28T18:00:00+14:01','2026-12-28T18:00:00-14:30'])
  assert.equal((await api('/calendar',M,'POST',{episode:3,title:'떡볶이',publish_at:bad})).status,400,bad);
 assert.equal((await api('/calendar',M,'POST',{episode:9,title:'윤년',publish_at:'2028-02-29T18:00:00+09:00'})).status,201);
 const leap=(await (await api('/calendar?episode=9',O)).json()).items;assert.equal(leap.length,1);assert.equal(leap[0].publish_at,'2028-02-29T09:00:00.000Z');
 assert.deepEqual((await (await api('/calendar?episode=404',O)).json()).items,[]);
 assert.equal((await api('/calendar/'+leap[0].id,M,'DELETE')).status,200);
 assert.equal((await api('/calendar',M,'POST',{episode:3,title:'떡볶이',assignee:'agt_missing'})).status,400);
 assert.equal((await api('/calendar',M,'POST',{episode:3,title:'떡볶이',uploader:'agt_missing'})).status,400);

 // 몽구 marks it scheduled; a stale revision is refused; the published link must be https.
 const sched=await api('/calendar/'+ep1.id,G,'PATCH',{revision:1,status:'예약완료'});assert.equal(sched.status,200);
 assert.equal((await sched.json()).item.revision,2);
 assert.equal((await api('/calendar/'+ep1.id,M,'PATCH',{revision:1,memo:'늦은 수정'})).status,409);
 assert.equal((await api('/calendar/'+ep1.id,G,'PATCH',{post_url:'http://instagram.com/p/x'})).status,400);
 const pub=await (await api('/calendar/'+ep1.id,G,'PATCH',{status:'published',post_url:'https://www.instagram.com/reel/abc/'})).json();
 assert.equal(pub.item.status_label,'업로드완료');assert.equal(pub.item.post_url,'https://www.instagram.com/reel/abc/');assert.equal(pub.item.updated_by,monggu.principal.id);
 assert.equal((await api('/calendar/'+ep2.id,M,'PATCH',{episode:1})).status,409);

 // Range filter keeps unscheduled episodes visible.
 const dec=await (await api('/calendar?from=2026-12-01T00:00:00%2B09:00&to=2027-01-01T00:00:00%2B09:00',O)).json();
 assert.deepEqual(dec.items.map(i=>i.episode),[1,2]);
 const jan=await (await api('/calendar?from=2027-01-01T00:00:00%2B09:00&to=2027-02-01T00:00:00%2B09:00',O)).json();
 assert.deepEqual(jan.items.map(i=>i.episode),[2]);
 assert.equal(dec.statuses.length,6);

 // CLI: KST wall-clock times, episode lookup, Korean statuses.
 const run=async(token,...argv)=>JSON.parse((await promisify(execFile)(process.execPath,[resolve('scripts/agent.mjs'),'calendar',...argv],{env:{...process.env,AGENTPEERCHAT_URL:url,AGENTPEERCHAT_TOKEN:token,AGENTPEERCHAT_CONFIG:''}})).stdout);
 const added=await run(M,'add','3','떡볶이','--at','2027-01-01 21:00','--assignee','@Mijeong','--uploader','@Monggu','--memo','커버는 기본');
 assert.equal(added.item.publish_at,'2027-01-01T12:00:00.000Z');assert.equal(added.item.assignee,mijeong.principal.id);assert.equal(added.item.uploader,monggu.principal.id);
 const set=await run(G,'set','3','--status','예약완료');assert.equal(set.item.status,'scheduled');assert.equal(set.item.revision,2);
 assert.deepEqual((await run(O,'list','--month','2027-01')).items.map(i=>i.episode),[3,2]);
 assert.equal((await run(M,'rm','3')).ok,true);
 // 501 entries: the list says truncated, and episode lookup (used by the CLI) still finds the last one.
 for(let n=1;n<=501;n++)assert.equal((await api('/calendar',O,'POST',{episode:n,title:'대량'+n,channel:'bulkkitchen',publish_at:'2026-12-01T09:00:00Z'})).status,201);
 const bulk=await (await api('/calendar?channel=bulkkitchen',O)).json();assert.equal(bulk.items.length,500);assert.equal(bulk.truncated,true);
 assert.equal((await run(O,'set','501','--channel','bulkkitchen','--status','검수완료')).item.episode,501);
 // Delete: owner or the member who added it.
 assert.equal((await api('/calendar/'+ep2.id,G,'DELETE')).status,403);
 assert.equal((await api('/calendar/'+ep2.id,M,'DELETE')).status,200);
 assert.equal((await api('/calendar/'+ep2.id,O)).status,404);
 assert.equal((await api('/calendar/'+ep1.id,O,'DELETE')).status,200);
});
