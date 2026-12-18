import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {agentPresence,headerAgents} from '../public/agent-presence.js';
import {workTier, nextWorkTierChange, MESSAGE_CHECK_MS, WORKING_WINDOW_MS} from '../public/work-status.js';
const now=1_000_000,agent={active:1},record=(state,last_checked_at)=>({active:1,notification:{state},last_checked_at});
const view=(state,extra={})=>agentPresence(agent,record(state),now,{now,...extra});
test('only a fresh native channel observation is online; checking the mailbox is not a live connection',()=>{
 assert.equal(view('connected').state,'online');assert.equal(view('connecting').state,'connecting');
 for(const s of ['stale','disconnected','unsupported'])assert.equal(view(s).state,'offline');
 assert.equal(agentPresence(agent,record('disconnected',new Date(now-30_000).toISOString()),now,{now}).state,'checking');
 assert.equal(view('unknown').state,'unknown');assert.equal(view('connected',{now:now+61_000}).state,'unknown');assert.equal(view('connected',{online:false}).state,'unknown');
 assert.equal(agentPresence(agent,record('connected'),0,{now}).state,'unknown');assert.equal(agentPresence({active:0},record('connected'),now,{now}).state,'disabled');
});
test('an unacknowledged fetched message is a short check, then working, and never for archived or stale observations',()=>{
 const busy={active:1,notification:{state:'connected'},working_since:new Date(now-5_000).toISOString()};
 assert.deepEqual(agentPresence(agent,busy,now,{now}),{state:'reviewing',label:'Checking'});
 assert.equal(agentPresence({active:0},busy,now,{now}).state,'disabled');
 assert.equal(agentPresence(agent,busy,now,{now:now+61_000}).state,'unknown');
 assert.equal(agentPresence(agent,{...busy,working_since:null},now,{now}).state,'online');
});
test('30 seconds is green, 2 minutes is blue, and 31 minutes is neither',()=>{
 assert.equal(MESSAGE_CHECK_MS,60_000);
 assert.equal(WORKING_WINDOW_MS,30*60*1000);
 const at=age=>new Date(now-age).toISOString();
 const tier=age=>agentPresence(agent,{active:1,notification:{state:'connected'},working_since:at(age)},now,{now});
 assert.deepEqual(tier(30_000),{state:'reviewing',label:'Checking'});
 assert.equal(tier(MESSAGE_CHECK_MS-1).state,'reviewing');
 assert.equal(workTier(at(30_000),now),'reviewing');
 assert.deepEqual(tier(2*60_000),{state:'working',label:'Working'});
 assert.equal(tier(MESSAGE_CHECK_MS).state,'working');
 assert.equal(workTier(at(2*60_000),now),'working');
 assert.equal(tier(31*60_000).state,'online');
 assert.equal(tier(WORKING_WINDOW_MS).state,'online');
 assert.equal(workTier(at(31*60_000),now),null);
 assert.equal(workTier(null,now),null);
 assert.equal(nextWorkTierChange(at(30_000),now),now-30_000+MESSAGE_CHECK_MS);
 assert.equal(nextWorkTierChange(at(2*60_000),now),now-2*60_000+WORKING_WINDOW_MS);
 assert.equal(nextWorkTierChange(at(31*60_000),now),null);
});
test('the 60 second check and the 30 minute stale window are defined once and shared with the API',async()=>{
 const [status,receiving,presence]=await Promise.all(['public/work-status.js','src/receiving.ts','public/agent-presence.js'].map(p=>readFile(p,'utf8')));
 assert.equal([...status.matchAll(/export const MESSAGE_CHECK_MS/g)].length,1);
 assert.equal([...status.matchAll(/export const WORKING_WINDOW_MS/g)].length,1);
 assert.match(receiving,/import \{ [^}]*\bWORKING_WINDOW_MS\b[^}]* \} from '\.\.\/public\/work-status\.js'/);
 assert.doesNotMatch(receiving,/const MESSAGE_CHECK_MS/);
 assert.doesNotMatch(receiving,/const WORKING_WINDOW_MS/);
 assert.match(presence,/workTier\(/);
 assert.match(await readFile('public/chat-workspace.css','utf8'),/\.person-avatar\.reviewing\{[^}]*#22A559/);
 const reviewing=/\.person-avatar\.reviewing\{[^}]*\}/.exec(await readFile('public/chat-workspace.css','utf8'))[0];
 assert.doesNotMatch(reviewing,/animation/);
 assert.match(await readFile('public/chat-workspace.css','utf8'),/\.person-avatar\.working\{[^}]*animation:working-ring/);
});
test('a message nobody picked up for over 10 minutes shows the agent as stalled, unless it is busy working',()=>{
 const t=2_000_000,base={active:1,notification:{state:'connected'}};
 const waiting=ms=>({...base,waiting_since:new Date(t-ms).toISOString()});
 assert.deepEqual(agentPresence(agent,waiting(11*60_000),t,{now:t}),{state:'stalled',label:'Stalled'});
 assert.equal(agentPresence(agent,waiting(9*60_000),t,{now:t}).state,'online');
 assert.equal(agentPresence(agent,{...waiting(11*60_000),working_since:new Date(t-120_000).toISOString()},t,{now:t}).state,'working');
 assert.equal(agentPresence({active:0},waiting(11*60_000),t,{now:t}).state,'disabled');
});

test('room header prioritizes stalled agents and excludes archived accounts',()=>{
 const agents=['disabled','online','checking','working','stalled'].map(state=>({kind:'agent',state}));
 const result=headerAgents([{kind:'owner'},...agents],p=>p);
 assert.deepEqual(result,{visible:[agents[4],agents[1],agents[2]],hidden:1});
 const stalled=agents.slice(1).map(p=>({...p,state:'stalled'}));
 assert.deepEqual(headerAgents(stalled,p=>p),{visible:stalled,hidden:0});
});

test('show explicit task summaries without leaking message previews', async()=>{
 const {reportedTask}=await import('../public/agent-presence.js');
 const record={task_source:'reported',task:'  빌드\n검증 중 '};
 assert.equal(reportedTask({state:'working'},record),'빌드 검증 중');
 for(const state of ['disabled','unknown'])assert.equal(reportedTask({state},record),'');
 for(const task_source of ['message',null,undefined])assert.equal(reportedTask({state:'working'},{...record,task_source}),'');
 const agents=['','a','b','c','d'].map(summary=>({kind:'agent',summary,state:'working'}));
 assert.deepEqual(headerAgents(agents,p=>p),{visible:agents.slice(1),hidden:1});
});
