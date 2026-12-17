import { avatarIcon } from './conversation-view.js';

export const READ_AVATAR_LIMIT = 4;
const avatarColors = ['#a45767', '#547767', '#526c9c', '#7861a0', '#916c43', '#477e85'];

export function avatarColor(name) {
  const label = name || '?';
  return avatarColors[Array.from(label).reduce((n, c) => n + c.codePointAt(0), 0) % avatarColors.length];
}

// Compact messenger-style faces for people who have fetched or acknowledged a message.
export function readAvatarModel(entries, { limit = READ_AVATAR_LIMIT, nameOf = id => id, iconOf = id => avatarIcon({ id, name: nameOf(id) }), whenOf = at => at, colorOf = avatarColor } = {}) {
  const list = entries instanceof Map ? [...entries] : [...entries];
  const rows = [];
  for (const item of list) {
    const [id, detail] = Array.isArray(item) ? item : [item.id, item];
    const readAt = detail?.readAt || detail?.fetched_at || detail?.ackedAt || detail?.acked_at || null;
    if (!id || !readAt) continue;
    const name = nameOf(id) || id;
    const when = whenOf(readAt);
    rows.push({
      id, name, readAt, when,
      initial: Array.from(name)[0]?.toUpperCase() || '?',
      icon: iconOf(id) || null,
      color: colorOf(name),
      title: `${name} · ${when}`
    });
  }
  rows.sort((a, b) => a.readAt < b.readAt ? -1 : a.readAt > b.readAt ? 1 : a.name.localeCompare(b.name) || String(a.id).localeCompare(String(b.id)));
  const shown = rows.slice(0, Math.max(0, limit));
  const hidden = rows.slice(shown.length);
  return {
    shown,
    extra: hidden.length,
    extraTitle: hidden.map(row => row.title).join(' · '),
    tooltip: rows.map(row => row.title).join(' · '),
    summaryNames: shown.map(row => row.name).join(', ') + (hidden.length ? ` +${hidden.length}` : '')
  };
}

export function fillReadAvatars(parent, model) {
  const create = tag => parent.ownerDocument.createElement(tag);
  parent.classList.add('read-avatars');
  for (const face of model.shown) {
    const node = create('span');
    node.className = 'read-face';
    node.title = face.title;
    node.setAttribute('aria-hidden', 'true');
    if (face.icon) {
      const image = create('img');
      image.src = face.icon;
      image.alt = '';
      node.append(image);
    } else {
      node.textContent = face.initial;
      node.style.background = face.color;
    }
    parent.append(node);
  }
  if (model.extra > 0) {
    const more = create('span');
    more.className = 'read-more';
    more.title = model.extraTitle;
    more.textContent = `+${model.extra}`;
    more.setAttribute('aria-hidden', 'true');
    parent.append(more);
  }
}
