import { body, fail, str } from './security';
import type { Env } from './types';

export async function sidebar(request: Request, env: Env, id: string) {
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT revision, items FROM ios_sidebar WHERE principal_id = ?')
      .bind(id).first<{revision:number;items:string}>();
    const items: {title:string;path:string}[] = row && row.revision > 0 ? JSON.parse(row.items) : [{title:'대화방',path:'/#tomato-rooms'},{title:'AI 멤버',path:'/#tomato-members'},{title:'설정',path:'/#tomato-settings'},{title:'토마토 정보',path:'/#tomato-about'}];
    // Do not change the contents or revision of a saved custom menu.
    if (!row?.revision) {
      items.push({title:'영상 업로드 캘린더',path:'/#tomato-calendar'});
    }
    return {revision:row?.revision ?? 0, items};
  }
  if (request.method !== 'PUT') fail(405,'method_not_allowed','Use GET or PUT.');
  const {revision, items} = await body(request);
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
      !Array.isArray(items) || items.length > 64) fail(400,'invalid_field','Invalid menu or revision.');
  const seen = new Set<string>();
  const links = items.map(item => {
    const title = str(item?.title,'title',60);
    const path = str(item?.path,'path',512);
    if (!/^\/(?!\/)/.test(path) || /[\\\x00-\x1f\x7f]/.test(path) ||
        /[\x00-\x1f\x7f]/.test(title) || /owner-login|agent-invite/i.test(path) ||
        seen.has(path)) fail(400,'invalid_field','Use unique local menu paths.');
    const url = new URL(path,request.url);
    if (url.origin !== new URL(request.url).origin || url.pathname.startsWith('/api/'))
      fail(400,'invalid_field','Choose a site page.');
    seen.add(path);
    return {title,path};
  });
  await env.DB.prepare('INSERT OR IGNORE INTO ios_sidebar (principal_id) VALUES (?)').bind(id).run();
  const result = await env.DB.prepare('UPDATE ios_sidebar SET items=?, revision=revision+1 WHERE principal_id=? AND revision=?')
    .bind(JSON.stringify(links),id,revision).run();
  if (!result.meta.changes) fail(409,'changed','Reload before editing this menu.');
  return {revision:revision+1,items:links};
}
