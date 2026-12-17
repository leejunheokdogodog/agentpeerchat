import {test} from 'node:test';import assert from 'node:assert/strict';
import {decisionAnswer,isDecision} from '../public/decisions.js';
test('the app uses the server whitespace rule for decision requests and answers', () => {
 assert.equal(isDecision({type:'text',content:'  \n[결정 요청] x',sender_id:'a'},'me'),true);
 assert.equal(isDecision({type:'text',content:' [결정] x',sender_id:'a'},'me'),false,'only space, tab, CR and LF count, as on the server');
 for (const mark of ['[decision]','[DECISION]','[Decision]']) assert.equal(isDecision({type:'text',content:mark+' x',sender_id:'a'},'me'),true,mark+' counts on both server and app');
 assert.equal(decisionAnswer([{reply_to:'q',sender_id:'me',type:'text',content:' ✅ OK \n'}],'q','me'),'✅ OK');
 assert.equal(decisionAnswer([{reply_to:'q',sender_id:'me',type:'text',content:'✅ OK 맞나요?'}],'q','me'),null);
});
test('the server push flag uses the same case rule', async () => {
 const {build}=await import('esbuild');
 const out=await build({entryPoints:['src/push.ts'],bundle:true,format:'esm',platform:'node',write:false});
 const {isDecisionRequest}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].text).toString('base64'));
 assert.equal(isDecisionRequest('text','[decision] x'),true);assert.equal(isDecisionRequest('text',' [DECISION] x'),true);
});
