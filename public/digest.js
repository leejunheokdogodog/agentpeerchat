// Plan item #1: show the conclusion first and keep long messages short until asked.
export const CONCLUSION_MARK=/^\s*\[(최종 결론|결론|최종|요약|정리|Conclusion|Summary)\]\s*/;
const FOLD_CHARS=420,FOLD_LINES=8;
const expanded=new Set();

const text=message=>message?.type==='text'&&typeof message.content==='string'?message.content:'';
export const isConclusion=message=>CONCLUSION_MARK.test(text(message));
export const latestConclusion=messages=>{for(let i=messages.length-1;i>=0;i--)if(isConclusion(messages[i]))return messages[i];return null;};
export const isLong=message=>{const value=text(message);return value.length>FOLD_CHARS||value.split('\n').length>FOLD_LINES;};

function node(tag,className,value){const item=document.createElement(tag);if(className)item.className=className;if(value!==undefined)item.textContent=value;return item;}

// Collapses a long bubble behind a "더 보기" toggle. Expanded bubbles stay open across re-renders.
export function foldBubble(bubble,message){
  if(!isLong(message))return null;
  const open=expanded.has(message.id),toggle=node('button','fold-toggle',open?'접기':'더 보기');toggle.type='button';
  bubble.classList.add('bubble-foldable');bubble.classList.toggle('bubble-folded',!open);toggle.setAttribute('aria-expanded',String(open));
  toggle.addEventListener('click',()=>{const now=!expanded.has(message.id);if(now)expanded.add(message.id);else expanded.delete(message.id);bubble.classList.toggle('bubble-folded',!now);toggle.textContent=now?'접기':'더 보기';toggle.setAttribute('aria-expanded',String(now));});
  return toggle;
}

// Sticky card at the top of the room with the most recent [결론] message.
export function conclusionBoard(message,senderName,onJump){
  const board=node('button','conclusion-board');board.type='button';board.dataset.conclusionId=message.id;
  const head=node('span','conclusion-head');head.append(node('span','conclusion-label','📌 결론'),node('span','conclusion-sender',senderName));
  board.append(head,node('span','conclusion-text',text(message).replace(CONCLUSION_MARK,'')));
  board.setAttribute('aria-label','결론 보기: '+text(message).replace(CONCLUSION_MARK,'').slice(0,80));
  board.addEventListener('click',()=>onJump(message.id));
  return board;
}

// Answers grouped under the request they reply to, one row per reply in time order,
// so parallel answers to different requests don't blur together in the timeline.
export const answersFor=(messages,id)=>{const original=messages.find(m=>m.id===id);return messages.filter(m=>m.reply_to===id&&m.sender_id!==original?.sender_id);};
const firstLine=message=>{const value=message.type==='text'&&typeof message.content==='string'?message.content:message.type==='json'?'JSON':message.type==='photo'?'사진':'첨부';return value.replace(/\s+/g,' ').trim().slice(0,90);};
export function answerBundle(replies,nameOf,onJump){
  if(!replies.length)return null;
  const bundle=node('div','answer-bundle');bundle.setAttribute('role','group');bundle.setAttribute('aria-label',`답변 ${replies.length}개`);
  bundle.append(node('span','answer-bundle-head',`↳ 답변 ${replies.length}`));
  for(const reply of replies){const row=node('button','answer-row');row.type='button';row.append(node('strong','',nameOf(reply.sender_id)),node('span','',firstLine(reply)));row.addEventListener('click',()=>onJump(reply.id));bundle.append(row);}
  return bundle;
}
// Where the unread run starts in the loaded page. When more is unread than was loaded,
// start at the top and remember how many unread messages sit above it.
export const unreadStart=(seen,total,loaded)=>{if(seen===undefined||!(total>seen)||!(loaded>0))return null;const count=total-seen;return {count,index:Math.max(0,loaded-count),older:Math.max(0,count-loaded)};};
