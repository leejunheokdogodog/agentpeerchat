import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const section=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
const photo={type:'image/jpeg',name:'a.jpg'},pdf={type:'application/pdf',name:'a.pdf'};
function fixture(){
  const dom={},state={selected:'A'},requests=[];
  const $=id=>dom[id]??={dataset:{},style:{},replaceChildren(){}};
  const input=$('#message-text');
  const context={state,$,URL,URLSearchParams,crypto,canEditRoom:()=>true,refresh:async()=>{},
    composer:{update(){},sent(){input.value=''}},compressPhoto:async()=>new Blob(['mock']),
    uploadAttachment:(path,file,type,item)=>new Promise((resolve,reject)=>requests.push({path,key:item?.key,resolve,reject}))};
  const api=runInNewContext([
    section('let staged=', 'function resetRoomUploads()').split('\n')[0],
    section('function resetRoomUploads()', 'function renderStaged()'),'function renderStaged(){}',
    section('async function stageFile','function uploadAttachment'),
    section('async function sendStaged',"$('#photo-viewer-close').addEventListener"),
    '({stageFile,sendStaged,sendGroupPhoto,resetRoomUploads,item:()=>staged})'
  ].join('\n'),context);
  return {...api,input,requests,switchRoom(){state.selected='B';api.resetRoomUploads();}};
}
test('changing rooms discards pending photo and avatar compression',async()=>{
  const f=fixture();
  const pending=[f.stageFile(photo),f.sendGroupPhoto(photo)];
  f.switchRoom();
  await Promise.all(pending);
  assert.equal(f.item(),null);
  assert.equal(f.requests.length,0);
});
test('one upload per submission, preserving captions and newer room drafts',async()=>{
  const f=fixture();
  await f.stageFile(pdf);
  f.input.value='설명 & +';
  const sent=f.sendStaged();
  await f.sendStaged();
  assert.equal(f.requests.length,1);
  assert.equal(new URL(f.requests[0].path,'https://example.org').searchParams.get('caption'),f.input.value);
  f.switchRoom();
  await f.stageFile(photo);
  f.input.value='설명 & +';
  f.requests[0].resolve();
  await sent;
  assert.equal(f.input.value,'설명 & +');
  assert.equal(f.item().threadId,'B');
  f.resetRoomUploads();
});
test('retry keeps the key and edits made during upload survive',async()=>{
  const f=fixture();
  await f.stageFile(pdf);
  f.input.value='caption';
  const first=f.sendStaged();
  f.requests[0].reject(new Error('offline'));
  await first;
  const retry=f.sendStaged();
  assert.ok(f.requests[0].key);
  assert.equal(f.requests[1].key,f.requests[0].key);
  f.input.value='new draft';
  f.requests[1].resolve();
  await retry;
  assert.equal(f.input.value,'new draft');
});
