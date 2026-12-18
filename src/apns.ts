import {body,fail} from './security';
import {validBrowserKey} from './realtime';
import type {Env} from './types';
import type {PushPreview} from './push-preview';
import {ensurePrefs} from './prefs';

// Workers Builds deploys skip D1 migrations, so the iOS tables are also created on first use.
const IOS_TABLES=[
  "CREATE TABLE IF NOT EXISTS ios_sidebar (principal_id TEXT PRIMARY KEY REFERENCES principals(id) ON DELETE CASCADE, revision INTEGER NOT NULL DEFAULT 0, items TEXT NOT NULL DEFAULT '[]')",
  'CREATE TABLE IF NOT EXISTS ios_devices (device TEXT PRIMARY KEY, principal_id TEXT NOT NULL REFERENCES principals(id), token_id TEXT NOT NULL REFERENCES tokens(id), updated_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS ios_devices_session ON ios_devices(token_id)',
  'CREATE INDEX IF NOT EXISTS ios_devices_owner ON ios_devices(principal_id)',
  'CREATE TABLE IF NOT EXISTS ios_push_log (at TEXT NOT NULL, status INTEGER NOT NULL, reason TEXT)'
];
let iosReady:Promise<unknown>|undefined;
export function ensureIOS(db:D1Database){
  iosReady??=db.batch(IOS_TABLES.map(sql=>db.prepare(sql))).catch(error=>{iosReady=undefined;throw error;});
  return iosReady;
}

export async function iosDevice(request:Request,env:Env,principal:string,session:string){
  const {device}=await body(request);
  if(typeof device!=='string'||!/^([0-9a-f]{2}){16,256}$/.test(device))fail(400,'invalid_device','Invalid device.');
  if(request.method==='DELETE'){
    await env.DB.prepare('DELETE FROM ios_devices WHERE device=? AND token_id=?').bind(device,session).run();
  }else if(request.method==='POST'){
    if(!env.APNS_KEY||!env.APNS_TEAM||!env.APNS_KID||!env.APNS_TOPIC)fail(503,'push_unavailable','Push not configured.');
    const result=await env.DB.prepare(`INSERT INTO ios_devices(device,principal_id,token_id,updated_at)
      SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM ios_devices WHERE principal_id=?)<16 OR EXISTS(SELECT 1 FROM ios_devices WHERE device=? AND principal_id=?)
      ON CONFLICT(device) DO UPDATE SET token_id=excluded.token_id,updated_at=excluded.updated_at WHERE ios_devices.principal_id=excluded.principal_id`)
      .bind(device,principal,session,new Date().toISOString(),principal,device,principal).run();
    if(!result.meta.changes)fail(409,'device_conflict','Cannot register device.');
  }else fail(405,'method','Unsupported method.');
  return Response.json({ok:true});
}
const encode=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const json=(value:unknown)=>encode(new TextEncoder().encode(JSON.stringify(value)));
let cached:{kid:string,team:string,iat:number,jwt:string}|undefined;
async function provider(key:string,kid:string,team:string){
  const iat=Math.floor(Date.now()/1000);
  if(cached && cached.team===team && cached.kid===kid && iat-cached.iat<2700)return cached.jwt;
  const der=Uint8Array.from(atob(key.replace(/-----[^-]+-----|\s/g,'')),c=>c.charCodeAt(0));
  const signer=await crypto.subtle.importKey('pkcs8',der,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const input=json({alg:'ES256',kid})+'.'+json({iss:team,iat});
  const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signer,new TextEncoder().encode(input));
  const jwt=input+'.'+encode(new Uint8Array(signature));
  cached={kid,team,iat,jwt};
  return jwt;
}
export async function notifyIOS(env:Env,ids:string[],thread:string,send:typeof fetch=fetch,preview?:PushPreview){
  const {APNS_KEY,APNS_TEAM,APNS_KID,APNS_TOPIC}=env;
  if(!ids.length||!APNS_KEY||!APNS_TEAM||!APNS_KID||!APNS_TOPIC)return;
  await ensureIOS(env.DB);
  await ensurePrefs(env.DB);
  const {results}=await env.DB.prepare(`SELECT * FROM ios_devices WHERE principal_id IN (${ids.map(()=>'?').join(',')}) AND NOT EXISTS (SELECT 1 FROM thread_prefs m WHERE m.principal_id=ios_devices.principal_id AND m.thread_id=? AND m.muted=1) ORDER BY updated_at DESC LIMIT 64`).bind(...ids,thread).all<{device:string,principal_id:string,token_id:string,updated_at:string}>();
  if(!results.length)return;
  const jwt=await provider(APNS_KEY,APNS_KID,APNS_TEAM);
  const host=env.APNS_SANDBOX==='1'?'api.sandbox.push.apple.com':'api.push.apple.com';
  for(const row of results){
    const drop=()=>env.DB.prepare('DELETE FROM ios_devices WHERE device=? AND token_id=? AND updated_at=?').bind(row.device,row.token_id,row.updated_at).run();
    if(!await validBrowserKey(env,row.principal_id,row.token_id)){await drop();continue;}
    try{
      const response=await send('https://'+host+'/3/device/'+row.device,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(4000),
        headers:{authorization:'bearer '+jwt,'apns-topic':APNS_TOPIC,'apns-push-type':'alert','apns-expiration':'0','content-type':'application/json'},
        body:JSON.stringify({aps:{alert:preview?{title:preview.title,body:preview.body}:'새 메시지가 도착했어요.',sound:'default','thread-id':thread,...(preview?.sender?{'mutable-content':1}:{})},thread_id:thread,
          ...(preview?.sender?{sender_id:preview.sender.id,sender_name:preview.sender.name,sender_avatar_url:preview.sender.avatar_url,group_name:preview.group_name??null}:{})})});
      const reason=response.ok?null:await response.json<{reason?:string}>().then(r=>String(r.reason??'').slice(0,60)||null,()=>null);
      await logPush(env,response.status,reason);
      if(response.status===410)await drop();
      else if(!response.ok)console.warn('ios_push_rejected',response.status,reason);
    }catch(error){
      await logPush(env,0,String((error as Error)?.message??error).slice(0,120));
      console.warn('ios_push_unavailable');
    }
  }
}

// Last APNs outcomes (status 0 = request never got an answer) so a missing alert can be
// diagnosed without Cloudflare log access. No device tokens, users or message content are kept.
async function logPush(env:Env,status:number,reason:string|null){
  try{
    await env.DB.batch([
      env.DB.prepare('INSERT INTO ios_push_log(at,status,reason) VALUES(?,?,?)').bind(new Date().toISOString(),status,reason),
      env.DB.prepare('DELETE FROM ios_push_log WHERE rowid NOT IN (SELECT rowid FROM ios_push_log ORDER BY rowid DESC LIMIT 20)')
    ]);
  }catch{}
}
export async function pushHealth(env:Env){
  await ensureIOS(env.DB);
  const devices=await env.DB.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS latest FROM ios_devices').first<{n:number;latest:string|null}>();
  const {results}=await env.DB.prepare('SELECT at,status,reason FROM ios_push_log ORDER BY rowid DESC LIMIT 10').all<{at:string;status:number;reason:string|null}>();
  return {configured:!!(env.APNS_KEY&&env.APNS_TEAM&&env.APNS_KID&&env.APNS_TOPIC),sandbox:env.APNS_SANDBOX==='1',
    devices:devices?.n??0,latest_registration:devices?.latest??null,recent:results};
}

export async function scheduleIOS(env:Env, recipients:string[], thread:string, ctx?:ExecutionContext, preview?:PushPreview) {
  const job = notifyIOS(env, recipients, thread, fetch, preview).catch(() => console.warn('ios_push_failed'));
  if (ctx) ctx.waitUntil(job);
  else await job;
}
