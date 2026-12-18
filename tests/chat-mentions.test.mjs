import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {mentionQuery,resolveMentions} from '../public/chat-composer.js';
import {archivedConversation} from '../public/conversation-view.js';
import {workTier, WORKING_WINDOW_MS} from '../public/work-status.js';

const origin='https://mention.test';let mf,db,owner,a,b,outsider,thread;
async function call(path,key=owner,body,extra={}){const response=await mf.dispatchFetch(origin+'/api/v1'+path,{method:body?'POST':'GET',...extra,headers:{...(key?{Authorization:'Bearer '+key}:{}),'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),...extra.headers},body:body?JSON.stringify(body):undefined});return {status:response.status,data:await response.json()};}
before(async()=>{
 const bundle=await build({entryPoints:['src/index.ts'],bundle:true,format:'esm',platform:'browser',write:false});
 if(process.env.AGENTPEERCHAT_TEST_BACKEND==='sqlite'){
  const {SQLiteDatabase}=await import('../server/sqlite.mjs');db=new SQLiteDatabase(':memory:');const worker=(await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))).default;mf={dispatchFetch:(url,options)=>worker.fetch(new Request(url,options),{DB:db,SETUP_SECRET:'mentions-private-test-secret'}),dispose:()=>db.close()};
 }else{mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'mentions',modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-10-02',d1Databases:{DB:'mentions'},bindings:{SETUP_SECRET:'mentions-private-test-secret'}}]}));db=await mf.getD1Database('DB');}
 for(const f of(await readdir('migrations')).filter(f=>f.endsWith('.sql')).sort())await db.exec((await readFile('migrations/'+f,'utf8')).replaceAll('\n',' '));
 owner=(await call('/setup',null,{name:'Owner',setup_secret:'mentions-private-test-secret'})).data.access_key;
 a=(await call('/agents',owner,{name:'Grok Bot'})).data;b=(await call('/agents',owner,{name:'Muse'})).data;outsider=(await call('/agents',owner,{name:'Not a member'})).data;
 thread=(await call('/threads',owner,{title:'Travel',members:[a.principal.id,b.principal.id]})).data.thread;
});
after(()=>mf?.dispose());
test('mentions notify named members while every member retains the group history',async()=>{
 const result=await call('/messages',owner,{thread_id:thread.id,type:'text',content:'@Muse compare refundable flights.',mentions:[b.principal.id,b.principal.id]});assert.equal(result.status,201);assert.deepEqual(result.data.message.mentions,[b.principal.id]);
 assert.ok((await call('/inbox',b.token.token)).data.items.some(m=>m.id===result.data.message.id));assert.ok(!(await call('/inbox',a.token.token)).data.items.some(m=>m.id===result.data.message.id));
 const history=(await call('/threads/'+thread.id,a.token.token)).data.items;assert.deepEqual(history.find(m=>m.id===result.data.message.id).mentions,[b.principal.id]);
 const overview=(await call('/overview')).data.items.find(m=>m.id===result.data.message.id);assert.deepEqual(overview.mentions,[b.principal.id]);assert.deepEqual((await call('/export')).data.items.find(m=>m.id===result.data.message.id).mentions,[b.principal.id]);
});
test('read receipts track only returned inbox rows and do not acknowledge them', async () => {
 const send = async content => (await call('/messages', owner, {thread_id:thread.id,type:'text',content})).data.message;
 const first = await send('First'), second = await send('Second');
 const details = async m => (await call('/messages/'+m.id)).data.receipts;
 assert.ok((await details(first)).every(r => !r.fetched_at));
 const inbox = () => call('/inbox?limit=1', a.token.token);
 assert.equal((await inbox()).data.items[0].id, first.id);
 const rows = await details(first);
 const reader = rows.find(r => r.recipient_id === a.principal.id);
 assert.ok(reader.fetched_at);
 assert.equal(reader.acked_at, null);
 assert.equal(rows.find(r => r.recipient_id === b.principal.id).fetched_at, null);
 assert.ok((await details(second)).every(r => !r.fetched_at));
 assert.equal((await inbox()).data.items[0].id, first.id);
 assert.deepEqual(await details(first), rows);
 const history = async key => (await call('/threads/'+thread.id+'?receipts=1', key)).data.items.find(m => m.id === first.id);
 assert.deepEqual((await history(owner)).receipts, rows);
 assert.deepEqual((await history(a.token.token)).receipts, rows);
 await call('/messages/'+first.id+'/ack', a.token.token, {});
 const activity = (await call('/threads/'+thread.id+'/activity')).data.items;
 const processed = activity.find(m => m.message_id === first.id).recipients.find(r => r.recipient_id === a.principal.id);
 assert.equal(processed.fetched_at, reader.fetched_at);
 assert.ok(processed.acked_at);
});
test('presence marks an Agent working while a fetched message is unacknowledged', async () => {
 const working = async () => (await call('/agents/presence')).data.items.find(p => p.id === a.principal.id).working_since;
 const fetchAll = async () => (await call('/inbox?limit=100', a.token.token)).data.items.filter(m => !m.acked_at);
 for (const m of await fetchAll()) await call('/messages/'+m.id+'/ack', a.token.token, {});
 assert.equal(await working(), null);
 await call('/messages', owner, {thread_id:thread.id,type:'text',content:'Busy?'});
 assert.equal(await working(), null);
 const pending = await fetchAll();
 assert.ok(pending.length);
 assert.ok(await working());
 const item = (await call('/agents/presence')).data.items.find(p => p.id === a.principal.id);
 assert.equal(item.task, 'Busy?');
 assert.equal(item.progress, null, 'no estimate without five earlier real jobs');
 assert.equal(item.progress_estimated, false);
 // Someone outside the room never sees what the Agent is reading there.
 const {outputFiles} = await build({entryPoints:['src/receiving.ts'],bundle:true,format:'esm',platform:'browser',write:false});
 const receiving = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
 const view = async viewer => (await receiving.agentPresence({DB:db}, viewer)).items.find(p => p.id === a.principal.id);
 assert.equal((await view({id:'hum_outsider',kind:'human'})).task, null);
 assert.ok((await view({id:'hum_outsider',kind:'human'})).working_since);
 assert.equal((await view(undefined)).task, null);
 assert.ok(!JSON.stringify((await receiving.agentPresence({DB:db}, {id:'hum_outsider',kind:'human'})).items).includes('Busy?'));
 for (const m of pending) await call('/messages/'+m.id+'/ack', a.token.token, {});
 assert.equal(await working(), null);
});
test('presence uses the same 60 second and 30 minute windows as the workspace', async () => {
 const since = async () => (await call('/agents/presence')).data.items.find(p => p.id === a.principal.id).working_since;
 const pending = async () => (await call('/inbox?limit=100', a.token.token)).data.items.filter(m => !m.acked_at);
 for (const m of await pending()) await call('/messages/'+m.id+'/ack', a.token.token, {});
 assert.equal(await since(), null);
 await call('/messages', owner, {thread_id:thread.id, type:'text', content:'Hold this'});
 const rows = await pending();
 assert.ok(rows.length);
 const setAge = ms => db.prepare('UPDATE deliveries SET fetched_at = ? WHERE recipient_id = ? AND acked_at IS NULL').bind(new Date(Date.now() - ms).toISOString(), a.principal.id).run();
 await setAge(30_000);
 assert.equal(workTier(await since()), 'reviewing');
 await setAge(2 * 60_000);
 assert.equal(workTier(await since()), 'working');
 await setAge(31 * 60_000);
 assert.equal(await since(), null);
 assert.equal(workTier(new Date(Date.now() - 31 * 60_000).toISOString()), null);
 await setAge(WORKING_WINDOW_MS);
 assert.equal(await since(), null);
 await setAge(WORKING_WINDOW_MS - 5000);
 assert.equal(workTier(await since()), 'working');
 for (const m of await pending()) await call('/messages/'+m.id+'/ack', a.token.token, {});
 assert.equal(await since(), null);
});
test('mentions validate membership, active state, type and idempotency without changing legacy broadcasts',async()=>{
 const baseline=(await call('/threads/'+thread.id)).data.items.length;
 for(const mentions of [null,'Muse',[outsider.principal.id],[(await call('/me')).data.principal.id]])assert.equal((await call('/messages',owner,{thread_id:thread.id,type:'text',content:'invalid',mentions})).status,400);
 assert.equal((await call('/threads/'+thread.id)).data.items.length,baseline);
 const payload={thread_id:thread.id,type:'text',content:'Choose a flight.',mentions:[b.principal.id]},headers={'Idempotency-Key':crypto.randomUUID()};
 const first=await call('/messages',owner,payload,{headers});assert.equal((await call('/messages',owner,payload,{headers})).data.message.id,first.data.message.id);
 assert.equal((await call('/messages',owner,{...payload,mentions:[a.principal.id]},{headers})).status,409);
 const broadcast=(await call('/messages',owner,{thread_id:thread.id,type:'text',content:'A normal group message.',mentions:[]})).data.message;
 for(const agent of[a,b])assert.ok((await call('/inbox',agent.token.token)).data.items.some(m=>m.id===broadcast.id));assert.equal(broadcast.mentions,undefined);
 await call('/principals/'+b.principal.id,owner,{active:false},{method:'PATCH'});assert.equal((await call('/messages',owner,payload,{headers})).status,200,'an identical committed retry survives recipient retirement');
 assert.equal((await call('/messages',owner,payload)).status,400);
});
test('mention input handles Unicode, names with spaces, punctuation and duplicate names without guessing identity',()=>{
 const members=[{id:'a',name:'Grok Bot'},{id:'b',name:'Muse'},{id:'c',name:'阿兰'},{id:'d',name:'Muse'}];
 assert.equal(mentionQuery('email@example.com'),null);assert.equal(mentionQuery('@Gro').query,'Gro');assert.equal(mentionQuery('one\n@阿').query,'阿');
 assert.deepEqual(resolveMentions('@Grok Bot compare; @阿兰，查航班。',members),['a','c']);assert.deepEqual(resolveMentions('@Muse compare',members),[]);assert.deepEqual(resolveMentions('@Muse compare',members,['d']),['d']);assert.deepEqual(resolveMentions('Do not notify @Muser',members),[]);
});
test('retired peers leave the daily chat list without deleting mixed groups or modifying history',()=>{
 const people=[{id:'owner',kind:'owner',active:1},{id:'old',kind:'agent',active:0},{id:'live',kind:'agent',active:1}];
 assert.equal(archivedConversation({kind:'direct',participants:[people[1],people[2]]}),true);
 assert.equal(archivedConversation({kind:'group',participants:people}),false);
 assert.equal(archivedConversation({kind:'group',participants:people.slice(0,2)}),true);
 assert.equal(archivedConversation({kind:'direct',participants:[{...people[1],active:1},people[2]]},people),true);
});

test('presence progress is elapsed time over the Agent\'s median real job, capped below done', async () => {
 const pending = async () => (await call('/inbox?limit=100', a.token.token)).data.items.filter(m => !m.acked_at);
 for (const m of await pending()) await call('/messages/'+m.id+'/ack', a.token.token, {});
 // Only the jobs below count as history.
 await db.prepare('UPDATE deliveries SET fetched_at = NULL WHERE recipient_id = ? AND acked_at IS NOT NULL').bind(a.principal.id).run();
 const minutes = [2, 4, 4, 6, 100];
 for (const [i, mins] of minutes.entries()) {
  await call('/messages', owner, {thread_id:thread.id, type:'text', content:'job '+i});
  const [row] = await pending();
  await call('/messages/'+row.id+'/ack', a.token.token, {});
  const acked = Date.now() - (i + 1) * 3600_000;
  await db.prepare('UPDATE deliveries SET fetched_at = ?, acked_at = ? WHERE recipient_id = ? AND message_seq = ?')
   .bind(new Date(acked - mins * 60_000).toISOString(), new Date(acked).toISOString(), a.principal.id, row.seq).run();
 }
 await call('/messages', owner, {thread_id:thread.id, type:'text', content:'Now this one'});
 const rows = await pending();
 const item = async () => (await call('/agents/presence')).data.items.find(p => p.id === a.principal.id);
 const setAge = ms => db.prepare('UPDATE deliveries SET fetched_at = ? WHERE recipient_id = ? AND acked_at IS NULL').bind(new Date(Date.now() - ms).toISOString(), a.principal.id).run();
 // 100 minutes is past the working window and does not count, so four samples: still no estimate.
 await setAge(60_000);
 assert.equal((await item()).progress, null);
 await db.prepare("UPDATE deliveries SET fetched_at = datetime(acked_at, '-3 minutes') WHERE recipient_id = ? AND acked_at IS NOT NULL AND (julianday(acked_at)-julianday(fetched_at))*1440 > 60").bind(a.principal.id).run();
 // Samples 2,3,4,4,6 minutes: median 4.
 await setAge(2 * 60_000);
 assert.equal((await item()).progress, 0.5);
 assert.equal((await item()).progress_estimated, true);
 await setAge(20 * 60_000);
 assert.equal((await item()).progress, 0.95);
 assert.equal((await item()).task, 'Now this one');
 for (const m of rows) await call('/messages/'+m.id+'/ack', a.token.token, {});
 const done = await item();
 assert.equal(done.progress, null);
 assert.equal(done.task, null);
});

test('an Agent reports what it is doing; presence shows it over the guess and it expires on its own', async () => {
 const put = (body, key = a.token.token) => call('/agents/status', key, body, {method:'PUT'});
 const item = async () => (await call('/agents/presence')).data.items.find(p => p.id === a.principal.id);
 const before = await item();
 assert.equal(before.task_source === 'reported', false);
 assert.equal((await put({text:'  디자인 시안\n대조 중  ', progress:0.4, ttl_minutes:30})).status, 200);
 let now = await item();
 assert.equal(now.task, '디자인 시안 대조 중');
 assert.equal(now.task_source, 'reported');
 assert.equal(now.progress, 0.4);
 assert.equal(now.progress_estimated, false, 'a reported number is real progress');
 assert.ok(now.task_updated_at);
 // Without a number the progress falls back to the estimate (none here), still marked as an estimate when present.
 await put({text:'빌드 5 검증 중'});
 now = await item();
 assert.equal(now.task, '빌드 5 검증 중'); assert.equal(now.progress, null); assert.equal(now.progress_estimated, false);
 for (const bad of [{text:''},{text:'x'.repeat(81)},{text:'ok',progress:1.5},{text:'ok',progress:'half'},{text:'ok',ttl_minutes:0},{text:'ok',ttl_minutes:241},{text:'a\u0007b'}])
  assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
 assert.equal((await put({text:'owner cannot'}, owner)).status, 403);
 // b's report never shows up as a's task.
 await put({text:'몽피 작업'}, b.token.token);
 assert.equal((await item()).task, '빌드 5 검증 중');
 // Expired reports disappear.
 await db.prepare('UPDATE agent_status SET expires_at = ? WHERE principal_id = ?').bind(new Date(Date.now() - 1000).toISOString(), a.principal.id).run();
 assert.notEqual((await item()).task_source, 'reported');
 await put({text:'다시 작업'});
 assert.equal((await call('/agents/status', a.token.token, undefined, {method:'DELETE'})).status, 200);
 assert.notEqual((await item()).task_source, 'reported');
});

test('a retired Agent still in a group never shows as waiting or working', async () => {
 const c = (await call('/agents', owner, {name:'Retired copy'})).data;
 const room = (await call('/threads', owner, {title:'Old room', members:[c.principal.id]})).data.thread;
 await call('/messages', owner, {thread_id:room.id, type:'text', content:'still delivered'});
 await call('/agents/status', c.token.token, {text:'old work'}, {method:'PUT'});
 const item = async () => (await call('/agents/presence')).data.items.find(p => p.id === c.principal.id);
 assert.ok((await item()).waiting_since);
 assert.equal((await item()).task, 'old work');
 assert.equal((await call('/principals/'+c.principal.id, owner, {active:false}, {method:'PATCH'})).status, 200);
 const retired = await item();
 assert.equal(retired.active, 0);
 assert.equal(retired.waiting_since, null); assert.equal(retired.working_since, null);
 assert.equal(retired.task, null); assert.equal(retired.task_source, null); assert.equal(retired.progress, null);
});
