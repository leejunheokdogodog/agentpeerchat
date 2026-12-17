// Decision requests: an agent starts a text message with "[결정 요청]" (also
// "[결정]" or "[Decision]"). The owner gets one-tap OK / 보류 buttons under it and a
// "결정 대기" inbox listing every request they have not answered yet. An answer
// is an ordinary reply that mentions the requester, so agents receive it
// through their normal mailbox.
// Same whitespace rule as the server (src/push.ts): space, tab, CR, LF.
export const DECISION_MARK=/^[ \t\n\r]*\[(결정 요청|결정요청|결정|Decision)\][ \t\n\r]*/i;
// i: [decision] / [DECISION] count too, matching the server (SQLite LIKE ignores ASCII case).
export const ANSWERS={ok:'✅ OK',hold:'⏸ 보류'};
export const isDecision=(message,meId)=>message?.type==='text'&&typeof message.content==='string'&&message.sender_id!==meId&&DECISION_MARK.test(message.content);
// Only an explicit OK / 보류 reply closes a request; a follow-up question does not.
export const ANSWER_MARK=/^[ \t\n\r]*(✅ OK|⏸ 보류)[ \t\n\r]*$/;
export const decisionAnswer=(messages,id,meId)=>{const reply=messages.find(m=>m.reply_to===id&&m.sender_id===meId&&m.type==='text'&&typeof m.content==='string'&&ANSWER_MARK.test(m.content));return reply?reply.content.trim():null;};
const node=(tag,className,text)=>{const item=document.createElement(tag);if(className)item.className=className;if(text!==undefined)item.textContent=text;return item;};

// All OK/보류 answers to one request share an idempotency key, so the server keeps only the first
// one even when two devices answer at the same moment (the other gets 409).
export function createDecisions({api,button,onOpen,onAnswered,toast}){
 let items=[],busy=new Set(),last=0,dialog=null;
 async function answer(message,choice){
  if(busy.has(message.id))return;busy.add(message.id);paintAll();
  try{await api('/messages',{method:'POST',data:{thread_id:message.thread_id,type:'text',content:ANSWERS[choice],reply_to:message.id,mentions:[message.sender_id]},key:'decision-'+message.id});items=items.filter(item=>item.id!==message.id);toast?.(choice==='ok'?'OK 보냈어요':'보류 보냈어요');await onAnswered?.();}
  catch(error){if(error.status===409){items=items.filter(item=>item.id!==message.id);toast?.('이미 다른 기기에서 결정했어요');await onAnswered?.();}else toast?.(error.message||'보내지 못했어요');}
  finally{busy.delete(message.id);paint();paintAll();}
 }
 function bar(message,answered){
  const wrap=node('div','decision-bar');wrap.dataset.decisionId=message.id;
  if(answered){wrap.classList.add('decision-done');wrap.append(node('span','decision-state','답변함 · '+answered.slice(0,40)));return wrap;}
  const ok=node('button','decision-ok','OK'),hold=node('button','decision-hold','보류');ok.type=hold.type='button';ok.disabled=hold.disabled=busy.has(message.id);
  ok.addEventListener('click',event=>{event.stopPropagation();void answer(message,'ok');});hold.addEventListener('click',event=>{event.stopPropagation();void answer(message,'hold');});
  wrap.append(node('span','decision-label','결정 요청'),ok,hold);return wrap;
 }
 function paintAll(){for(const wrap of document.querySelectorAll('.decision-bar[data-decision-id]'))for(const b of wrap.querySelectorAll('button'))b.disabled=busy.has(wrap.dataset.decisionId);}
 function paint(){
  button.hidden=!items.length;button.textContent='';button.append(node('span','','결정 대기'),node('b','',String(items.length)));button.setAttribute('aria-label','결정 대기 '+items.length+'개');
  if(dialog?.open)fill();
 }
 function fill(){
  const list=dialog.querySelector('.decision-list');list.textContent='';
  if(!items.length){list.append(node('p','decision-empty','기다리는 결정이 없어요.'));return;}
  for(const item of items){
   const row=node('div','decision-row'),open=node('button','decision-open');open.type='button';
   open.append(node('strong','',item.sender_name||'Agent'),node('small','',(item.thread_title||'대화')+' · '+new Date(item.created_at).toLocaleString()),node('span','',String(item.content).replace(DECISION_MARK,'').slice(0,160)));
   open.addEventListener('click',()=>{dialog.close();onOpen(item);});
   row.append(open,bar(item,null));list.append(row);
  }
 }
 function show(){
  if(!dialog){dialog=node('dialog','decision-dialog');const head=node('header','');const close=node('button','icon-button','×');close.type='button';close.setAttribute('aria-label','닫기');close.addEventListener('click',()=>dialog.close());head.append(node('h2','','결정 대기'),close);dialog.append(head,node('div','decision-list'));dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});document.body.append(dialog);}
  fill();dialog.showModal();void refresh(true);
 }
 async function refresh(force=false){
  if(!force&&Date.now()-last<5000)return;last=Date.now();
  try{items=(await api('/decisions')).items||[];}catch{return;}paint();
 }
 button.addEventListener('click',show);
 setInterval(()=>{if(document.visibilityState==='visible')void refresh();},60000);
 return {refresh,bar,answer,stop:()=>{items=[];paint();}};
}

// After opening a thread from the inbox, bring the request into view.
export function focusMessage(id){let tries=0;const timer=setInterval(()=>{const target=document.querySelector(`#message-list [data-message-id="${CSS.escape(id)}"]`);if(target){clearInterval(timer);target.scrollIntoView({block:'center'});target.classList.add('message-highlight');setTimeout(()=>target.classList.remove('message-highlight'),1600);}else if(++tries>40)clearInterval(timer);},150);}
