import {test} from 'node:test';import assert from 'node:assert/strict';
// Minimal browser stand-ins for the push client.
globalThis.navigator ??= {};Object.defineProperty(globalThis,'navigator',{value:{serviceWorker:{ready:Promise.resolve()},userAgent:'test'},configurable:true});
globalThis.Notification={permission:'granted'};globalThis.PushManager=function(){};
const {createPushClient}=await import('../public/pwa.js');
const key=Buffer.from(Uint8Array.from({length:65},(_,i)=>i?i:4)).toString('base64url');
function client(serverMode,fail=()=>false){
 const store=new Map(),seen=[];const subscription={options:{applicationServerKey:null},toJSON:()=>({endpoint:'https://fcm.googleapis.com/x',keys:{}})};
 const api=async(path,{data}={})=>{if(path==='/push/key')return {public_key:key};if(fail())throw new Error('offline');return {ok:true,mode:serverMode(data.mode)};};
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
test('the device choice survives an old server and a failed save shows the last applied mode', async () => {
 // 1. Old server: choosing decisions-only shows all, but the choice is kept and applied after the upgrade.
 let upgraded=false;const legacy=client(mode=>upgraded?mode:'all');legacy.push.defaultMode('all');await legacy.push.restore();
 const chosen=await legacy.push.setMode('decisions');
 assert.deepEqual([chosen.ok,chosen.mode],[false,'all']);assert.equal(legacy.push.mode(),'decisions');assert.equal(legacy.push.applied(),'all');
 upgraded=true;await legacy.push.restore();assert.deepEqual(legacy.seen.at(-1),['decisions','decisions']);assert.equal(legacy.push.applied(),'decisions');
 // 2. Server applied all, device chose decisions, then a save fails: the box returns to all.
 let offline=false;const flaky=client(()=> 'all',()=>offline);flaky.push.defaultMode('decisions');await flaky.push.restore();
 assert.deepEqual(flaky.seen.at(-1),['all','decisions']);
 offline=true;const failed=await flaky.push.setMode('all');
 assert.deepEqual([failed.ok,failed.mode],[false,'all'],'the checkbox shows the last server value, not the device choice');
 assert.ok(failed.error);assert.equal(flaky.push.mode(),'decisions','a failed save leaves the device choice unchanged');
 const failedAgain=await flaky.push.setMode('decisions');assert.deepEqual([failedAgain.ok,failedAgain.mode],[false,'all']);
});
