import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionAnswer, ANSWERS } from '../public/decisions.js';

test('only exact owner button replies resolve the matching request', () => {
  const reply = { type: 'text', sender_id: 'owner', reply_to: 'request' };
  const answer = messages => decisionAnswer(messages, 'request', 'owner');
  for (const content of Object.values(ANSWERS)) {
    const messages = [
      { ...reply, content: content + ' 맞나요?' },
      { ...reply, content, sender_id: 'agent' },
      { ...reply, content, reply_to: 'other' }
    ];
    assert.equal(answer(messages), null);
    assert.equal(answer([...messages, { ...reply, content }]), content);
  }
});
