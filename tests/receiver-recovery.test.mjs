import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {drainNative} from '../scripts/native-mailbox.mjs';
import {writeState} from '../scripts/native-runtime.mjs';

async function fixture(t,content='ok'){
 const root=await mkdtemp(join(tmpdir(),'rx-test-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const identity={url:'https://example.invalid',principal_id:'agt_test'};
 const items=['a','b','c'].map(k=>({id:'msg_'+k,thread_id:'thr_a',sender_id:'agt_'+k,mentions:['agt_test'],content}));
 const calls=[],posts=[];
 let fail=false;
 const request=async(url,{body,idempotencyKey})=>{
  const path=new URL(url).pathname.slice(7);
  if(path==='/receiver/lease')return {acquired:true,fence:'1'};
  if(path==='/agents/status')return {};
  if(path==='/inbox')return {items:items.slice()};
  if(path==='/threads/thr_a')return {thread:{members:[]}};
  if(path==='/messages'){posts.push({body,idempotencyKey});return {};}
  if(path.endsWith('/ack')){
   if(fail&&items.length===2){fail=false;throw Error('retry');}
   assert.equal(path,'/messages/'+items[0].id+'/ack');items.shift();return {};
  }
  throw Error(path);
 };
 const engine={run:async({message})=>{calls.push([...(message.batch??[]),message].map(x=>x.id));return 'done';}};
 return {calls,posts,root,identity,items,interrupt(){fail=true;},drain:()=>drainNative({identity,engine,root,request,batch:true})};
}
test('batch cap is measured in UTF-8 bytes',async t=>{
 const f=await fixture(t,'한'.repeat(2100));await f.drain();assert.equal(f.calls.length,3);
});
test('partial ACK retry retains reply recipients and idempotency key',async t=>{
 const f=await fixture(t);f.interrupt();await assert.rejects(f.drain(),/retry/);await f.drain();
 assert.equal(f.calls.length,1);assert.deepEqual(f.posts[0],f.posts[1]);
});
test('recover after saving the lead before writing member pointers',async t=>{
 const f=await fixture(t);
 await writeState(join(f.root,'receipts','msg_c.json'),{message_id:'msg_c',thread_id:'thr_a',principal_id:f.identity.principal_id,url:f.identity.url,phase:'queued',members:f.items.map(m=>m.id)});
 await f.drain();assert.deepEqual(f.calls,[['msg_a','msg_b','msg_c']]);
});
