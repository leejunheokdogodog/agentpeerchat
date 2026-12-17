import {test} from 'node:test';import assert from 'node:assert/strict';
import {decisionAnswer,isDecision} from '../public/decisions.js';
test('the app uses the server whitespace rule for decision requests and answers', () => {
 assert.equal(isDecision({type:'text',content:'  \n[결정 요청] x',sender_id:'a'},'me'),true);
 assert.equal(isDecision({type:'text',content:' [결정] x',sender_id:'a'},'me'),false,'only space, tab, CR and LF count, as on the server');
 assert.equal(decisionAnswer([{reply_to:'q',sender_id:'me',type:'text',content:' ✅ OK \n'}],'q','me'),'✅ OK');
 assert.equal(decisionAnswer([{reply_to:'q',sender_id:'me',type:'text',content:'✅ OK 맞나요?'}],'q','me'),null);
});
