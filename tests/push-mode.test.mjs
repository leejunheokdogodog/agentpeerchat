import {test} from 'node:test';import assert from 'node:assert/strict';
// Minimal browser stand-ins for the push client.
globalThis.navigator ??= {};Object.defineProperty(globalThis,'navigator',{value:{serviceWorker:{ready:Promise.resolve()},userAgent:'test'},configurable:true});
globalThis.Notification={permission:'granted'};globalThis.PushManager=function(){};
const {createPushClient}=await import('../public/pwa.js');
const key=Buffer.from(Uint8Array.from({length:65},(_,i)=>i?i:4)).toString('base64url');
function client(serverMode){
 const store=new Map(),seen=[];const subscription={options:{applicationServerKey:null},toJSON:()=>({endpoint:'https://fcm.googleapis.com/x',keys:{}})};
 const api=async(path,{data}={})=>path==='/push/key'?{public_key:key}:{ok:true,mode:serverMode(data.mode)};
 const experience={ready:async()=>({pushManager:{getSubscription:async()=>subscription,subscribe:async()=>subscription}})};
 const push=createPushClient({api,experience,storage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,v)},onMode:(applied,wanted)=>seen.push([applied,wanted])});
 return {push,seen,store};
}
test('restore and enable report the mode the server actually stored', async () => {
 const legacy=client(()=> 'all');legacy.push.defaultMode('decisions');
 assert.equal(await legacy.push.restore(),true);assert.deepEqual(legacy.seen.at(-1),['all','decisions'],'a server without push_mode reports all; the preference is kept for later');
 assert.equal(await legacy.push.enable(),true);assert.deepEqual(legacy.seen.at(-1),['all','decisions']);
 const current=client(mode=>mode);current.push.defaultMode('decisions');await current.push.restore();assert.deepEqual(current.seen.at(-1),['decisions','decisions']);
 const result=await legacy.push.setMode('decisions');assert.equal(result.ok,false);assert.equal(result.mode,'all');
});
