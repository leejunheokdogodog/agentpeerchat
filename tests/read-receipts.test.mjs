import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readAvatarModel, fillReadAvatars, READ_AVATAR_LIMIT, avatarColor} from '../public/read-receipts.js';

function element() {
  const doc = {createElement(tag) { return make(tag); }};
  function make(tag) {
    const node = {
      tag, ownerDocument: doc, className: '', title: '', attrs: {}, style: {}, children: [], text: '',
      classList: {add(name) { node.className = [...new Set(`${node.className} ${name}`.trim().split(/\s+/))].join(' '); }},
      setAttribute(key, value) { this.attrs[key] = value; },
      append(...kids) { this.children.push(...kids); },
      set textContent(value) { this.text = String(value); this.children = []; },
      get textContent() { return this.children.length ? this.children.map(child => child.textContent).join('') : this.text; }
    };
    return node;
  }
  return make('button');
}

const people = [
  ['agt_grok', {readAt: '2026-12-17T01:00:30.000Z'}],
  ['agt_muse', {readAt: '2026-12-17T01:00:10.000Z'}],
  ['agt_plain', {readAt: '2026-12-17T01:02:00.000Z'}],
  ['hum_lee', {readAt: '2026-12-17T01:03:00.000Z'}],
  ['agt_claude', {readAt: '2026-12-17T01:04:00.000Z'}],
  ['agt_late', {ackedAt: '2026-12-17T01:05:00.000Z'}]
];
const names = {agt_grok: 'Grok Bot', agt_muse: 'Muse', agt_plain: 'Mina', hum_lee: 'Lee', agt_claude: 'Claude', agt_late: 'Dots'};
const when = at => `Read at ${at.slice(11, 16)}`;

test('read avatars use profile photos, fall back to an initial, and collapse the rest', () => {
  const model = readAvatarModel(people, {nameOf: id => names[id], whenOf: when});
  assert.equal(READ_AVATAR_LIMIT, 4);
  assert.deepEqual(model.shown.map(face => face.id), ['agt_muse', 'agt_grok', 'agt_plain', 'hum_lee']);
  assert.equal(model.extra, 2);
  assert.equal(model.shown[0].icon, '/avatars/muse.svg');
  assert.equal(model.shown[1].icon, '/avatars/grok.svg');
  assert.equal(model.shown[2].icon, null);
  assert.equal(model.shown[2].initial, 'M');
  assert.equal(model.shown[2].color, avatarColor('Mina'));
  assert.equal(model.shown[0].title, 'Muse · Read at 01:00');
  assert.match(model.extraTitle, /Claude · Read at 01:04/);
  assert.match(model.extraTitle, /Dots · Read at 01:05/);
  assert.equal(model.summaryNames, 'Muse, Grok Bot, Mina, Lee +2');
  const button = element();
  fillReadAvatars(button, model);
  assert.match(button.className, /read-avatars/);
  assert.equal(button.children.length, 5);
  assert.equal(button.children[0].children[0].tag, 'img');
  assert.equal(button.children[0].children[0].src, '/avatars/muse.svg');
  assert.equal(button.children[0].title, 'Muse · Read at 01:00');
  assert.equal(button.children[2].textContent, 'M');
  assert.equal(button.children[2].style.background, avatarColor('Mina'));
  assert.equal(button.children[2].children.length, 0);
  assert.equal(button.children[4].className, 'read-more');
  assert.equal(button.children[4].textContent, '+2');
  assert.match(button.children[4].title, /Claude · Read at 01:04/);
});

test('read avatar styles stay circular on desktop and mobile', async () => {
  const css = await readFile('public/chat-workspace.css', 'utf8');
  assert.match(css, /\.read-face\{[^}]*border-radius:50%/);
  assert.match(css, /@media\(max-width:800px\)\{\.read-face\{[^}]*width:24px/);
  assert.match(css, /\.read-more\{[^}]*border-radius:999px/);
});
