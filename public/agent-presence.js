// Transport presence. A fetched-but-unacked message is a short green check, then blue work.
import {workTier} from './work-status.js';
export const STALL_MS=10*60*1000;
export function agentPresence(person,record,observedAt,{now=Date.now(),online=globalThis.navigator?.onLine!==false}={}){
 if(person.active===0||person.active===false||record?.active===0)return {state:'disabled',label:'Archived'};
 // Snapshot freshness is separate from MESSAGE_CHECK_MS. A poll older than a minute is unknown.
 if(!online||!record||!observedAt||now-observedAt>60000)return {state:'unknown',label:'Unknown status'};
 const tier=workTier(record.working_since,now);
 if(tier==='reviewing')return {state:'reviewing',label:'Checking'};
 if(tier==='working')return {state:'working',label:'Working'};
 // A message nobody has picked up for 10 minutes means the listener or runner is stuck.
 if(record.waiting_since&&now-Date.parse(record.waiting_since)>STALL_MS)return {state:'stalled',label:'Stalled'};
 const status=record.notification?.state;
 if(status==='connected')return {state:'online',label:'Online'};
 if(status==='connecting')return {state:'connecting',label:'Connecting'};
 if(status==='unknown')return {state:'unknown',label:'Unknown status'};
 if(record.last_checked_at&&now-Date.parse(record.last_checked_at)<90000)return {state:'checking',label:'Mailbox checked recently'};
 return {state:'offline',label:'Offline'};
}

export function headerAgents(members, presenceFor) {
 const stalled = [], others = [];
 for (const person of members) {
  if (person.kind !== 'agent') continue;
  const {state} = presenceFor(person);
  if (state === 'disabled') continue;
  (state === 'stalled' ? stalled : others).push(person);
 }
 const visible = stalled.concat(others.slice(0, Math.max(0, 3 - stalled.length)));
 return {visible, hidden: stalled.length + others.length - visible.length};
}
