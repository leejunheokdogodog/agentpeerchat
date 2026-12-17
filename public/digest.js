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
