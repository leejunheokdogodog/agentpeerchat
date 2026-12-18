import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {generateKeyPairSync,verify} from 'node:crypto';
const {outputFiles}=await build({entryPoints:['src/apns.ts'],bundle:true,write:false,format:'esm'});
const {notifyIOS}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
test('APNs signs alerts, uses a generic alert without a preview, removes invalid and expired sessions',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const device='ab'.repeat(32);
 let active=true,drops=0,calls=0;
 const env={APNS_KEY:privateKey.export({type:'pkcs8',format:'pem'}),APNS_KID:'fake',APNS_TEAM:'test',APNS_TOPIC:'test.app',APNS_SANDBOX:'1',
 DB:{batch:async()=>[],prepare(sql){return {bind(){return this},first:async()=>active,all:async()=>({results:[{device,principal_id:'owner',token_id:'test',updated_at:'time'}]}),run(){if(/^CREATE/.test(sql))return;assert.match(sql,/DELETE FROM ios_devices/);drops++}}}}};
 const mock=async(url,options)=>{
   assert.equal(url,'https://api.sandbox.push.apple.com/3/device/'+device);
   assert.equal(options.headers['apns-topic'],'test.app');
   const [header,payload,sig]=options.headers.authorization.slice(7).split('.');
   assert.equal(JSON.parse(Buffer.from(payload,'base64url')).iss,'test');
   assert.ok(verify('sha256',Buffer.from(header+'.'+payload),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')));
   assert.deepEqual(JSON.parse(options.body),{aps:{alert:'새 메시지가 도착했어요.',sound:'default','thread-id':'room'},thread_id:'room'});
   calls++;
   return new Response(null,{status:410});
 };
 await notifyIOS(env,['owner'],'room',mock);
 assert.equal(calls,1);assert.equal(drops,1);
 active=false;
 await notifyIOS(env,['owner'],'room',mock);
 assert.equal(calls,1);assert.equal(drops,2);
});

test('text, photo and voice each schedule one alert for the other member across retries',async()=>{
 const {SQLiteDatabase}=await import('../server/sqlite.mjs');
 const {readFile,readdir}=await import('node:fs/promises');
 const {outputFiles}=await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',
   plugins:[{name:'capture-alerts',setup(b){
     b.onLoad({filter:/\/apns\.ts$/},()=>({contents:'export function iosDevice(){}; export async function ensureIOS(){}; export async function pushHealth(){}; export function scheduleIOS(env,ids,thread){env.alerts.push({ids,thread})}'}));
   }}]});
 const worker=(await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))).default;
 const db=new SQLiteDatabase(':memory:');
 const env={DB:db,SETUP_SECRET:'local-test-setup-secret-32-bytes-long',alerts:[]};
 try {
  for(const file of (await readdir('migrations')).filter(f=>f.endsWith('.sql')).sort())
    await db.exec((await readFile('migrations/'+file,'utf8')).replaceAll('\n',' '));
  async function post(path,body,key,id=crypto.randomUUID(),mime='application/json',expected=201){
    const res=await worker.fetch(new Request('https://agentpeerchat.test/api/v1/'+path,{method:'POST',
      headers:{'content-type':mime,'idempotency-key':id,...(key?{authorization:'Bearer '+key}:{})},
      body:mime==='application/json'?JSON.stringify(body):body}),env);
    assert.equal(res.status,expected,path);
    return res.json();
  }
  const owner=await post('setup',{name:'Owner',setup_secret:env.SETUP_SECRET});
  const agent=await post('agents',{name:'Sender'},owner.access_key);
  const key=agent.token.token;
  const thread=(await post('threads',{title:'Test',members:[owner.principal.id]},key)).thread.id;
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1AAAAABJRU5ErkJggg==','base64');
  for(const [path,body,mime] of [
    ['messages',{thread_id:thread,type:'text',content:'hello'},'application/json'],
    ['threads/'+thread+'/photos',png,'image/png'],
    ['threads/'+thread+'/files?name=voice.m4a',Buffer.from('mock audio'),'audio/mp4']
  ]){
    const id=crypto.randomUUID();
    for(const status of [201,200]) await post(path,body,key,id,mime,status);
  }
  assert.deepEqual(env.alerts,Array(3).fill({ids:[owner.principal.id],thread}));
 } finally {db.close()}
});

test('a muted room skips the device but another room still alerts', async()=>{
  const {SQLiteDatabase}=await import('../server/sqlite.mjs');
  const db=new SQLiteDatabase(':memory:');
  try {
    await db.exec("CREATE TABLE ios_devices(device TEXT,principal_id TEXT,token_id TEXT,updated_at TEXT); CREATE TABLE thread_prefs(principal_id TEXT,thread_id TEXT,muted INTEGER,updated_at TEXT); INSERT INTO ios_devices VALUES('abc','me','t','now'); INSERT INTO thread_prefs VALUES('me','quiet',1,'now'),('me','other',0,'now');");
    const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const env={APNS_KEY:privateKey.export({type:'pkcs8',format:'pem'}),APNS_KID:'mute',APNS_TEAM:'test',APNS_TOPIC:'test.app',
      DB:{batch:async(list)=>{for(const s of list)await s.run();return []},prepare(sql){return sql.includes('FROM tokens') ? {bind(){return this},first:async()=>true} : db.prepare(sql)}}};
    const hits=[];
    const send=async(url,options)=>{hits.push(JSON.parse(options.body).thread_id);return new Response(null,{status:200})};
    await notifyIOS(env,['me'],'quiet',send);
    await notifyIOS(env,['me'],'other',send);
    assert.deepEqual(hits,['other']);
    await db.prepare("UPDATE thread_prefs SET muted=0 WHERE thread_id='quiet'").run();
    await notifyIOS(env,['me'],'quiet',send);
    assert.deepEqual(hits,['other','quiet'],'unmuting brings the alert back');
  } finally {db.close()}
});

test('iOS mutes saved by #42 move into thread_prefs once and never undo a later unmute', async()=>{
  const {SQLiteDatabase}=await import('../server/sqlite.mjs');
  const {outputFiles}=await build({entryPoints:['src/prefs.ts'],bundle:true,write:false,format:'esm'});
  const {moveOldMutes}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
  const db=new SQLiteDatabase(':memory:');
  try {
    await moveOldMutes(db).catch(()=>assert.fail('no old table is fine'));
    await db.exec("CREATE TABLE thread_prefs(principal_id TEXT,thread_id TEXT,pinned_at TEXT,muted INTEGER NOT NULL DEFAULT 0,archived_at TEXT,read_seq INTEGER,updated_at TEXT NOT NULL,PRIMARY KEY(principal_id,thread_id)); CREATE TABLE ios_muted_threads(principal_id TEXT,thread_id TEXT,PRIMARY KEY(principal_id,thread_id)); INSERT INTO thread_prefs VALUES('me','pinned','then',0,NULL,7,'then'); INSERT INTO ios_muted_threads VALUES('me','pinned'),('me','new');");
    await moveOldMutes(db);
    const rows=async()=>(await db.prepare('SELECT thread_id,muted,pinned_at,read_seq FROM thread_prefs ORDER BY thread_id').all()).results;
    assert.deepEqual(await rows(),[{thread_id:'new',muted:1,pinned_at:null,read_seq:null},{thread_id:'pinned',muted:1,pinned_at:'then',read_seq:7}]);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM ios_muted_threads').first()).n,0);
    await db.prepare("UPDATE thread_prefs SET muted=0 WHERE thread_id='new'").run();
    await moveOldMutes(db);
    assert.equal((await rows())[0].muted,0);
  } finally {db.close()}
});

test('push health shows device count and recent APNs outcomes without tokens', async()=>{
  const {SQLiteDatabase}=await import('../server/sqlite.mjs');
  const {outputFiles}=await build({entryPoints:['src/apns.ts'],bundle:true,write:false,format:'esm'});
  const fresh=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text+'\n//health').toString('base64'));
  const db=new SQLiteDatabase(':memory:');
  try {
    await db.exec("PRAGMA foreign_keys=OFF; CREATE TABLE thread_prefs(principal_id TEXT,thread_id TEXT,pinned_at TEXT,muted INTEGER NOT NULL DEFAULT 0,archived_at TEXT,read_seq INTEGER,updated_at TEXT NOT NULL,PRIMARY KEY(principal_id,thread_id))");
    const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const env={APNS_KEY:privateKey.export({type:'pkcs8',format:'pem'}),APNS_KID:'k',APNS_TEAM:'t',APNS_TOPIC:'test.app',
      DB:{batch:list=>db.batch(list),prepare(sql){return sql.includes('FROM tokens') ? {bind(){return this},first:async()=>true} : db.prepare(sql)}}};
    assert.deepEqual((await fresh.pushHealth(env)).devices,0);
    const device='cd'.repeat(32);
    await db.prepare("INSERT INTO ios_devices VALUES(?,'me','tok','now')").bind(device).run();
    await fresh.notifyIOS(env,['me'],'room',async()=>new Response(JSON.stringify({reason:'BadDeviceToken'}),{status:400}));
    await fresh.notifyIOS(env,['me'],'room',async()=>{throw new TypeError('Network connection lost.')});
    await fresh.notifyIOS(env,['me'],'room',async()=>new Response(null,{status:200}));
    const health=await fresh.pushHealth(env);
    assert.equal(health.configured,true);assert.equal(health.devices,1);
    assert.deepEqual(health.recent.map(r=>[r.status,r.reason]),[[200,null],[0,'Network connection lost.'],[400,'BadDeviceToken']]);
    assert.ok(!JSON.stringify(health).includes(device));
    for(let i=0;i<25;i++)await fresh.notifyIOS(env,['me'],'room',async()=>new Response(null,{status:200}));
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM ios_push_log').first()).n,20);
  } finally {db.close()}
});
test('Worker outbound fetches never use redirect:error (Workers rejects it without a compat flag)',async()=>{
 const {readFile,readdir}=await import('node:fs/promises');
 for(const f of await readdir('src'))if(f.endsWith('.ts'))assert.doesNotMatch(await readFile('src/'+f,'utf8'),/redirect\s*:\s*['"]error['"]/,f);
});

test('push preview shows sender, room and plain-text message start',async()=>{
 const {outputFiles}=await build({entryPoints:['src/push-preview.ts'],bundle:true,write:false,format:'esm'});
 const m=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
 assert.equal(m.plainText('**PR #39** 머지 완료\n- `npm test` 통과\n> [링크](https://x.y)'),'PR #39 머지 완료 npm test 통과 링크');
 assert.equal(m.plainText('snake_case_name 그대로'),'snake_case_name 그대로');
 assert.equal(m.previewBody('artifact',{media:'image',caption:'*여기*'}),'사진 · 여기');
 assert.equal(m.previewBody('artifact',{media:'file',content_type:'audio/mp4',name:'voice.m4a'}),'음성 메시지');
 assert.equal(m.previewBody('json',{a:1}),'');
 const long='가'.repeat(300);const env={DB:{prepare:()=>({bind(){return this},first:async()=>({title:'독고독 AI 단톡방'})})}};
 const group=await m.pushPreview(env,'thr_abc',{id:'agt_m',name:'몽피'},'text',long);assert.equal(group.title,'몽피 · 독고독 AI 단톡방');assert.equal([...group.body].length,120);assert.ok(group.body.endsWith('…'));
 const direct=await m.pushPreview({DB:{prepare(){throw Error('no lookup for direct rooms')}}},'thr_dm_x',{id:'agt_b',name:'번개맨'},'text','안녕');assert.deepEqual(direct,{title:'번개맨',body:'안녕',sender:{id:'agt_b',name:'번개맨',avatar_url:null},group_name:null});
});
test('APNs sends the preview as a titled alert',async()=>{
 const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});let body;
 const env={APNS_KEY:privateKey.export({type:'pkcs8',format:'pem'}),APNS_KID:'k',APNS_TEAM:'t',APNS_TOPIC:'a.b',
  DB:{batch:async()=>[],prepare(){return {bind(){return this},first:async()=>true,all:async()=>({results:[{device:'cd'.repeat(32),principal_id:'owner',token_id:'t',updated_at:'x'}]}),run(){}}}}};
 await notifyIOS(env,['owner'],'room',async(url,o)=>{body=JSON.parse(o.body);return new Response(null,{status:200});},{title:'몽피',body:'안녕하세요'});
 assert.deepEqual(body.aps.alert,{title:'몽피',body:'안녕하세요'});assert.equal(body.aps['thread-id'],'room');
});

test('communication alerts carry sender fields and a signed avatar link that only opens the current picture',async()=>{
 const {outputFiles}=await build({entryPoints:['src/push-avatar.ts'],bundle:true,write:false,format:'esm'});
 const a=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
 let avatar='data:image/png;base64,iVBORw0KGgo=';
 const env={SETUP_SECRET:'s3cret',DB:{prepare:()=>({bind(){return this},first:async()=>({avatar})})}};
 const link=await a.signedAvatarUrl(env,'https://x.dev','agt_m',avatar);assert.match(link,/^https:\/\/x\.dev\/api\/v1\/push-avatar\/agt_m\?v=[a-z0-9]+&exp=\d+&sig=[\w-]{43}$/);
 const get=u=>a.pushAvatarRoute(new Request(u),env,new URL(u).pathname.slice(7));
 const ok=await get(link);assert.equal(ok.status,200);assert.equal(ok.headers.get('content-type'),'image/png');
 assert.equal((await get(link.replace(/sig=.{4}/,'sig=AAAA'))).status,404);
 assert.equal((await get(link.replace('agt_m','agt_x'))).status,404);
 const old=await a.signedAvatarUrl(env,'https://x.dev','agt_m',avatar,Date.now()-8*24*3600e3);assert.equal((await get(old)).status,404);
 avatar='data:image/png;base64,iVBORw0KGgoAAAA=';assert.equal((await get(link)).status,404);
 assert.equal(await a.signedAvatarUrl(env,'https://x.dev','agt_m',null),null);
 const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});let body;
 const apnsEnv={APNS_KEY:privateKey.export({type:'pkcs8',format:'pem'}),APNS_KID:'k',APNS_TEAM:'t',APNS_TOPIC:'a.b',
  DB:{batch:async()=>[],prepare(){return {bind(){return this},first:async()=>true,all:async()=>({results:[{device:'ef'.repeat(32),principal_id:'owner',token_id:'t',updated_at:'x'}]}),run(){}}}}};
 await notifyIOS(apnsEnv,['owner'],'room',async(u,o)=>{body=JSON.parse(o.body);return new Response(null,{status:200});},{title:'몽피 · 방',body:'hi',sender:{id:'agt_m',name:'몽피',avatar_url:link},group_name:'방'});
 assert.equal(body.aps['mutable-content'],1);assert.equal(body.sender_id,'agt_m');assert.equal(body.sender_name,'몽피');assert.equal(body.sender_avatar_url,link);assert.equal(body.group_name,'방');assert.equal(body.thread_id,'room');
});
