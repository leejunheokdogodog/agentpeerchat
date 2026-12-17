export function threadPeople(thread) { return thread?.participants ?? thread?.members ?? []; }
export function isDisabled(person) { return person?.active === 0 || person?.active === false; }
export function avatarIcon(person) {
  if (person.avatar?.startsWith('data:image/')) return person.avatar;
  if (person.avatar?.startsWith('/api/v1/principals/')) return person.avatar;
  const presets = {dots: '/avatars/dots.svg', grok: '/avatars/grok.svg', muse: '/avatars/muse.svg', claude: '/avatars/claude.png'};
  if (/^preset:(dots|grok|muse|claude)$/.test(person.avatar ?? '')) return presets[person.avatar.slice(7)];
  const name = person.name.toLowerCase();
  if (/^muse(?:\b|\s)/.test(name)) return '/avatars/muse.svg';
  if (/^dots(?:\b|\s)/.test(name)) return '/avatars/dots.svg';
  if (/^(grok|grog)/.test(name)) return '/avatars/grok.svg';
  if (/^claude(?:\b|\s)/.test(name)) return '/avatars/claude.png';
  return null;
}

// A conversation with no enabled peer belongs in history, not the daily chat list.
export function archivedConversation(thread, principals = []) {
 const directory=new Map(principals.map(person=>[person.id,person]));
 const peers=threadPeople(thread).filter(person=>!['owner','human'].includes(person.kind));
 return peers.length>0&&(thread.kind==='direct'?peers.some(person=>isDisabled(directory.get(person.id)||person)):peers.every(person=>isDisabled(directory.get(person.id)||person)));
}
