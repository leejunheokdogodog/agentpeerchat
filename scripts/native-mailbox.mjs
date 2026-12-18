import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {requestJSON} from './client-transport.mjs';
import {readState,writeState} from './native-runtime.mjs';
import {jobImageDir,extractImages,uploadImages,removeJobImageDir} from './reply-images.mjs';

// Consecutive pending messages in one room become a single turn (oldest first) with one
// reply, so a burst of feedback is read together instead of answered piecemeal.
// AGENTPEERCHAT_BATCH=0 restores one turn per message.
const BATCH_MAX=10,BATCH_BYTES=12000;
// While a long turn runs, a new owner message, direct message or mention gets one automatic
// "received, working on <status>" note per room, written by the receiver itself: no model, no
// tools, no commands. The input stays pending and is answered normally after the turn; the
// model sees interim_reply_sent so a pure status question is not answered twice.
// AGENTPEERCHAT_BUSY_ACK=0 disables it.
// At most one note per room per job (the turn's lead message), kept on disk so a restart
// or retry of the same job never sends another one.
const BUSY_AFTER=60000,BUSY_EVERY=20000;
const valid=m=>/^msg_[A-Za-z0-9_]+$/.test(m.id||'')&&/^thr_[A-Za-z0-9_]+$/.test(m.thread_id||'');

// Each result is fsynced before sending. Retrying a send or ACK never reruns tools.
export async function drainNative({identity,root,engine,signal=engine.signal,request=requestJSON,batch=process.env.AGENTPEERCHAT_BATCH!=='0',busyAck=process.env.AGENTPEERCHAT_BUSY_ACK!=='0',busyAfter=BUSY_AFTER,busyEvery=BUSY_EVERY}){
 const holder=randomUUID();let lease,lost=false,timer,renewal;
 const call=(path,options={})=>request(identity.url.replace(/\/$/,'')+'/api/v1'+path,{token:identity.token,...options});
 const renew=async()=>{const value=await call('/receiver/lease',{method:'POST',body:{holder}});if(!value.acquired||lease&&lease.fence!==value.fence)throw Error('Another receiver owns this identity.');return value;};
 const receiptPath=id=>join(root,'receipts',id+'.json');
 const load=async message=>{const r=await readState(receiptPath(message.id));if(r&&(r.principal_id!==identity.principal_id||r.url!==identity.url||r.thread_id!==message.thread_id))throw Error('Saved result belongs to another connection.');return r;};
 // Presence shows what the Agent is on; never message text, since every viewer sees reported status.
 const earlyPath=id=>join(root,'early-acks',id+'.json');
 const members=new Map();
 const roomOf=async id=>{if(!members.has(id))members.set(id,(await call('/threads/'+id+'?after=0&limit=1')).thread?.members||[]);return members.get(id);};
 const isNote=m=>String(m.idempotency_key||'').startsWith('native-busy-ack-');
 const jobPath=(job,thread)=>join(root,'early-acks','job-'+job+'-'+thread+'.json');
 const watchBusy=(current,headers,thread,job)=>{
  if(!busyAck)return()=>{};
  const started=Date.now();let stopped=false,active=false;
  const tick=async()=>{
   if(stopped||active||lost||Date.now()-started<busyAfter)return;active=true;
   try{
    const page=await call('/inbox?after=0&limit=20');
    for(const m of Array.isArray(page.items)?page.items:[]){
     if(stopped||lost)break;
     if(!valid(m)||current.has(m.id)||m.sender_id===identity.principal_id)continue;
     if(await readState(earlyPath(m.id))||await readState(receiptPath(m.id)))continue;
     const room=await roomOf(m.thread_id),owner=room.some(p=>p.id===m.sender_id&&p.kind==='owner');
     if(isNote(m))continue;
     const human=room.some(p=>p.id===m.sender_id&&p.kind!=='agent');
     // Agents only get a note for a direct mention or DM; another agent's note never triggers one.
     if(!owner&&!(m.thread_id.startsWith('thr_dm_')&&human)&&!(m.mentions||[]).includes(identity.principal_id))continue;
     if(!human&&m.reply_to&&!(m.mentions||[]).includes(identity.principal_id))continue;
     // The work summary is shown only in the room the work belongs to.
     let now='';if(m.thread_id===thread)try{now=(await call('/agents/status')).status?.text||'';}catch{}
     const content=(now?`지금 「${now}」 작업 중이에요.`:'지금 다른 작업을 처리하는 중이에요.')+' 새 메시지는 받았지만 아직 반영 전이에요. 이후 메시지도 모두 접수되며, 지금 작업이 끝나면 순서대로 처리할게요. (자동 접수 알림)';
     if(await readState(jobPath(job,m.thread_id)))continue;
     // At most once: the room is marked for this job before the note is sent.
     await writeState(jobPath(job,m.thread_id),{job,thread_id:m.thread_id,message_id:m.id,at:new Date().toISOString()});
     await call('/messages',{method:'POST',send:true,idempotencyKey:'native-busy-ack-'+m.id,headers,body:{thread_id:m.thread_id,type:'text',content,reply_to:m.id,mentions:[m.sender_id]}});
     await writeState(earlyPath(m.id),{message_id:m.id,thread_id:m.thread_id,sent_at:new Date().toISOString()});
    }
   }catch{/* A missed note is harmless: the message is still answered after the turn. */}
   finally{active=false;}
  };
  const interval=setInterval(()=>void tick(),busyEvery);
  return()=>{stopped=true;clearInterval(interval);};
 };
 const status=async text=>{try{await call('/agents/status',text?{method:'PUT',body:{text,ttl_minutes:30}}:{method:'DELETE'});}catch{}};
 try{
  lease=await renew();
  timer=setInterval(()=>{if(!renewal)renewal=renew().catch(()=>{lost=true;void engine.close();}).finally(()=>renewal=null);},30000);
  const headers={'X-AgentPeerChat-Receiver':lease.fence};
  let processed=0,modelTurns=0,more=true;
  const stop=()=>{if(signal?.aborted||lost)throw Error('Receiver stopped or lost its lease; inputs remain pending.');};
  const finish=async(lead,receipt,members)=>{
   if(signal?.aborted||lost)throw Error('Receiver lost its lease; saved result is retained.');
   // The same idempotency key must carry the same recipients after a partial ACK.
   if(receipt.recipients===undefined){
    receipt.recipients=[...new Set(members.filter(m=>m.mentions?.length).map(m=>m.sender_id))];
    await writeState(receiptPath(lead.id),receipt);
   }
   // Images the model attached go first, each keyed by job and position so a retry cannot repeat one.
   if(receipt.images?.length)await uploadImages(call,{threadId:lead.thread_id,leadId:lead.id,images:receipt.images,headers});
   if(receipt.content!==null)await call('/messages',{method:'POST',send:true,idempotencyKey:'native-reply-'+lead.id,headers,body:{thread_id:lead.thread_id,type:'text',content:receipt.content,reply_to:lead.id,...(receipt.recipients.length?{mentions:receipt.recipients}:{})}});
   // Earlier members first; the lead (which holds the result) is acknowledged last.
   for(const m of members){await call('/messages/'+m.id+'/ack',{method:'POST',headers});if(m.id!==lead.id){const r=await readState(receiptPath(m.id));if(r){r.phase='acked';await writeState(receiptPath(m.id),r);}}processed++;}
   receipt.phase='acked';await writeState(receiptPath(lead.id),receipt);
   await removeJobImageDir(receipt.image_dir);
  };
  const run=async(lead,receipt,earlier)=>{
   const checkpoint={...receipt,save:async patch=>{Object.assign(receipt,patch);await writeState(receiptPath(lead.id),receipt);}};
   const context=await call('/threads/'+lead.thread_id+'?after=0&limit=1');
   const sender=new Set([...earlier,lead].map(m=>m.sender_id)),names=(context.thread?.members||[]).filter(p=>sender.has(p.id)).map(p=>String(p.name).split(' - ')[0]);
   await status(`${names.join('·')||'새'} 요청 처리 중${earlier.length?` (${earlier.length+1}건)`:''}`.slice(0,80));
   const mark=async m=>(await readState(earlyPath(m.id)))?{...m,interim_reply_sent:true}:m;
   const leadIn=await mark(lead),earlierIn=await Promise.all(earlier.map(mark));
   const stopWatch=watchBusy(new Set([...earlier,lead].map(m=>m.id)),{'X-AgentPeerChat-Receiver':lease.fence},lead.thread_id,lead.id);
   const imageDir=await jobImageDir(identity.principal_id,lead.id).catch(()=>null);
   let text;try{modelTurns++;text=await engine.run({message:earlierIn.length?{...leadIn,batch:earlierIn}:leadIn,thread:context.thread,checkpoint,imageDir});}finally{stopWatch();}
   if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>16384)throw Error('Native task must return a nonempty answer within 16384 UTF-8 bytes.');
   const silent=text.trim()==='[agentpeerchat:no-reply]';
   const {text:body,images}=silent?{text:'',images:[]}:await extractImages(text,imageDir);
   Object.assign(receipt,{phase:'completed',content:silent||(!body&&images.length)?null:body||text,images,image_dir:imageDir,completed_at:new Date().toISOString()});await writeState(receiptPath(lead.id),receipt);
  };
  while(more&&!signal?.aborted){
   const page=await call('/inbox?after=0&limit=20');if(!Array.isArray(page.items))throw Error('Invalid pending mailbox page.');
   if(!page.items.every(valid))throw Error('Invalid message identity.');
   // Another receiver's automatic received note is informational: confirm it without a model turn.
   const items=[];
   for(const m of page.items){if(isNote(m)&&!await load(m)){stop();await call('/messages/'+m.id+'/ack',{method:'POST',headers});processed++;}else items.push(m);}
   if(!items.length){more=page.items.length>0;continue;}
   // Restore the whole queued group even if the process stopped between receipt writes.
   const queued=new Map();
   for(const item of items){
    const saved=await load(item);
    if(saved?.phase==='queued'&&saved.members){
     if(saved.members.at(-1)!==item.id)throw Error('Invalid saved batch.');
     for(const id of saved.members)queued.set(id,saved);
    }
   }
   for(let i=0;i<items.length;){
    stop();if(!valid(items[i]))throw Error('Invalid message identity.');
    const first=await load(items[i]);let group=[items[i]],j=i+1;
    const saved=queued.get(items[i].id);
    if(saved){
     group=items.slice(i,i+saved.members.length);
     if(group.length!==saved.members.length||group.some((m,k)=>m.id!==saved.members[k]||m.thread_id!==saved.thread_id))throw Error('Incomplete queued batch; inputs remain pending.');
     j=i+group.length;
    }else if(first?.batch_lead){
     // Resume a batch saved before a restart: its remaining members are still pending, in order.
     const lead=await readState(receiptPath(first.batch_lead)),ids=new Set(lead?.members||[]);
     while(j<items.length&&ids.has(items[j].id)&&items[j].thread_id===items[i].thread_id)group.push(items[j++]);
     if(group.at(-1).id!==first.batch_lead)throw Error('Missing batch lead; inputs remain pending.');
    }else if(!first&&batch){
     let size=Buffer.byteLength(JSON.stringify([items[i]]));
     while(j<items.length&&group.length<BATCH_MAX&&items[j].thread_id===items[i].thread_id&&valid(items[j])){
      size+=1+Buffer.byteLength(JSON.stringify(items[j]));if(size>BATCH_BYTES||queued.has(items[j].id)||await load(items[j]))break;group.push(items[j++]);
     }
    }
    i=j;
    const lead=group.at(-1),earlier=group.slice(0,-1);
    let receipt=await load(lead);
    if(group.length===1&&!receipt?.members){
     // Single message: unchanged behaviour.
     if(receipt?.phase!=='completed'&&receipt?.phase!=='acked'){
      receipt??={message_id:lead.id,thread_id:lead.thread_id,url:identity.url,principal_id:identity.principal_id,phase:'queued'};
      await writeState(receiptPath(lead.id),receipt);await run(lead,receipt,[]);
     }
     await finish(lead,receipt,[lead]);await status(null);continue;
    }
    if(!receipt){
     // The lead receipt is written before member receipts, so a member never points at nothing.
     receipt={message_id:lead.id,thread_id:lead.thread_id,url:identity.url,principal_id:identity.principal_id,phase:'queued',members:group.map(m=>m.id)};
     await writeState(receiptPath(lead.id),receipt);
    }
    if(receipt.phase==='queued'){
     for(const m of earlier)if(!await load(m))await writeState(receiptPath(m.id),{message_id:m.id,thread_id:m.thread_id,url:identity.url,principal_id:identity.principal_id,phase:'batched',batch_lead:lead.id});
    }
    const pendingEarlier=earlier.filter(m=>receipt.members?.includes(m.id));
    if(receipt.phase!=='completed'&&receipt.phase!=='acked')await run(lead,receipt,pendingEarlier);
    await finish(lead,receipt,[...pendingEarlier,lead]);await status(null);
   }
   more=items.length>0;
  }
  return {model_started:modelTurns>0,acknowledged:processed,model_finished_at:modelTurns?new Date().toISOString():undefined,pending_after:false};
 }finally{clearInterval(timer);await renewal;if(lease)await call('/receiver/lease',{method:'DELETE',body:{holder,fence:lease.fence}}).catch(()=>{});}
}
