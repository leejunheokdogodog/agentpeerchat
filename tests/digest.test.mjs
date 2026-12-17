import {test} from 'node:test';import assert from 'node:assert/strict';
import {answersFor,latestConclusion} from '../public/digest.js';
test('answers are grouped under the request they reply to and never mix across requests',()=>{
 const messages=[{id:'a',sender_id:'owner',type:'text',content:'요청 A'},{id:'b',sender_id:'owner',type:'text',content:'요청 B'},
  {id:'r1',sender_id:'x',reply_to:'a',type:'text',content:'A 답'},{id:'r2',sender_id:'y',reply_to:'b',type:'text',content:'B 답'},
  {id:'r3',sender_id:'y',reply_to:'a',type:'text',content:'A 답 2'},{id:'r4',sender_id:'owner',reply_to:'a',type:'text',content:'자기 답장'}];
 assert.deepEqual(answersFor(messages,'a').map(m=>m.id),['r1','r3']);assert.deepEqual(answersFor(messages,'b').map(m=>m.id),['r2']);assert.deepEqual(answersFor(messages,'r1'),[]);
 assert.equal(latestConclusion([...messages,{id:'c',type:'text',content:'[결론] 끝'}]).id,'c');
});

test('unreadStart keeps the divider when every loaded message is unread',async()=>{
  const {unreadStart}=await import('../public/digest.js');
  assert.deepEqual(unreadStart(7,10,50),{count:3,index:47,older:0});
  assert.deepEqual(unreadStart(0,50,50),{count:50,index:0,older:0});
  assert.deepEqual(unreadStart(0,120,50),{count:120,index:0,older:70});
  assert.equal(unreadStart(10,10,50),null);
  assert.equal(unreadStart(undefined,10,50),null);
  assert.equal(unreadStart(0,5,0),null);
});
