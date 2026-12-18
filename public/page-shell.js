// Trusted shell for /pages/:slug. The uploaded page runs in a sandboxed frame with an opaque
// origin; this relays its small per-viewer state (favorites etc.) to /api/v1/pages/:slug/state.
const frame=document.getElementById('page'),slug=frame?.dataset.slug;
const api='/api/v1/pages/'+encodeURIComponent(slug)+'/state';
let state=null,writing=Promise.resolve();
const load=async()=>state??=(await (await fetch(api,{headers:{Accept:'application/json'}})).json()).data||{};
addEventListener('message',async event=>{
  const m=event.data;
  if(!frame||event.source!==frame.contentWindow||!m||m.type!=='tomato-store'||typeof m.key!=='string'||m.key.length>100)return;
  const reply=(value,error)=>frame.contentWindow.postMessage({type:'tomato-store-reply',id:m.id,value,error},'*');
  try{
    const data=await load();
    if(m.op==='get')return reply(data[m.key]??null);
    if(m.op!=='set')return reply(null,'unsupported');
    if(m.value===null||m.value===undefined)delete data[m.key];else data[m.key]=m.value;
    const body=JSON.stringify({data});
    writing=writing.then(()=>fetch(api,{method:'PUT',headers:{'Content-Type':'application/json'},body})).then(r=>{if(!r.ok)throw Error('save failed '+r.status);});
    await writing;reply(true);
  }catch(error){writing=Promise.resolve();reply(null,String(error?.message||error));}
});
