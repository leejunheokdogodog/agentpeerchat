// Isolated web shell smoke test. Only temporary SQLite accounts on loopback.
import { chromium, webkit } from 'playwright';
import { mkdtemp,rm } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { build } from 'esbuild';
import { createApplication } from '../server/app.mjs';
import assert from 'node:assert/strict';

const bundle = await build({entryPoints:['src/index.ts'],bundle:true,format:'esm',platform:'node',write:false});
for (const [engine,width] of [[chromium,1280],[webkit,375]]) {
  const worker = (await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].text).toString("base64")+"#"+width)).default;
  const browser = await engine.launch({executablePath:process.env[engine.name()+"_BIN"]});
  const dir = await mkdtemp(join(tmpdir(), 'calendar-test-'));
  const secret = 'temporary-calendar-browser-test';
  const probe = createServer();
  await new Promise(resolve => probe.listen(0,'127.0.0.1',resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = 'http://127.0.0.1:'+port;
  const app = await createApplication({worker,databasePath:join(dir,'test.sqlite'),setupSecret:secret,publicUrl:base,assetsDirectory:resolve('public'),migrationsDirectory:resolve('migrations')});
  try {
    await new Promise(r=>app.server.listen(port,'127.0.0.1',r));

    const page = await browser.newPage({viewport:{width,height:840},timezoneId:'America/Los_Angeles',serviceWorkers:'block'});
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror',e => { console.error(e); errors.push(e); });
    const api = async (path, data, method='POST') => {
      const response = await page.request.fetch(base+'/api/v1/'+path,{method,data,headers:{Origin:base}});
      assert(response.ok(),path+' '+response.status());
      return response.json();
    };
    const owner = await api('setup',{name:'Tester',setup_secret:secret});
    await api('session',{access_key:owner.access_key});
    const menu = await api('ios/sidebar',undefined,'GET');
    const link = menu.items.find(i => i.title === '영상 업로드 캘린더');
    assert.equal(link.path,'/#tomato-calendar');
    const list = async () => (await api('calendar',undefined,'GET')).items;
    await api('calendar',{episode:1,title:'김치볶음밥',status:'revising',memo:'검수'});
    let ranges = 0;
    await page.route('**/api/v1/calendar?*', async route => {
      const response = await route.fetch();
      const data = await response.json();
      ranges++;
      await route.fulfill({response, json:{...data,truncated:ranges===1 || ranges===2}});
    });
    // A full month is retried by week. Every week also returns the undated entry.
    await api('calendar',{episode:99,title:'범위 확인',publish_at:new Date().toISOString()});
    await page.goto(base+link.path);
    await page.locator('#tomato-calendar [role=status]:has-text("조회 한도")').waitFor();
    assert(ranges >= 5);
    assert.equal(await page.locator('.cal-pending .cal-entry').count(),1);
    await page.unroute('**/api/v1/calendar?*');
    await api('calendar/'+(await list()).find(item=>item.episode===99).id,undefined,'DELETE');
    await page.locator('#cal-add').waitFor();
    await page.locator('.cal-pending .cal-entry').click();
    await page.uncheck('[name=pending]');
    await page.fill('[name=date]','2027-01-01');
    await page.fill('[name=time]','18:00');
    await page.selectOption('[name=status]','reviewed');
    await page.click('#tomato-calendar [type=submit]');
    await page.locator('.cal-grid:has-text("김치볶음밥")').waitFor();
    const uploads = await list();
    assert.equal(uploads[0].publish_at,'2027-01-01T09:00:00.000Z');
    assert.equal(uploads[0].revision,2);
    assert.equal(uploads[0].status,'reviewed');
    await page.click('#cal-week');
    assert.equal(await page.locator('.cal-day').count(),7);
    await page.click('[aria-label="2026-12-30 일정 추가"]');
    await page.fill('[name=episode]','2');
    await page.fill('[name=title]','김치전');
    await page.fill('[name=memo]','<img src=x onerror=alert(1)>'+'메모'.repeat(100));
    await page.fill('[name=time]','21:00');
    await page.selectOption('[name=uploader]',{label:'Tester'});
    await page.click('#tomato-calendar [type=submit]');
    await page.locator('.cal-entry:has-text("김치전")').first().waitFor();
    assert.equal((await list())[0].publish_at,'2026-12-30T12:00:00.000Z');
    assert.equal(await page.locator('.cal-entry img').count(),0);
    assert.equal((await list())[0].uploader,owner.principal.id);
    await api('calendar/'+(await list())[0].id,{memo:'예약 재확인',status:'failed'},'PATCH');
    await api('calendar',{episode:3,title:'궁중떡볶이',status:'producing',memo:'레시피 검토'});
    await api('calendar/'+uploads[0].id,{status:'published',post_url:'https://example.org/reel'},'PATCH');
    await page.click('#cal-refresh');
    await page.locator('.weekly .cal-post').waitFor();
    await page.locator('.cal-pending .cal-entry').waitFor();
    for (const id of ['week','month']) {
      await page.click('#cal-'+id);
      assert(await page.locator('#tomato-calendar').evaluate(el=>el.scrollWidth<=el.clientWidth));
      const active = page.locator('#cal-'+id);
      assert.equal(await active.getAttribute('aria-pressed'),'true');
      assert.equal(await active.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(38, 40, 44)');
      assert.equal(await page.locator('.cal-grid .cal-post').getAttribute('href'),'https://example.org/reel');
      if (id==='month' && width===375) {
        const failed = page.locator('.cal-count[data-status=failed]');
        assert.equal(await failed.innerText(),'2화');
        assert.equal(await failed.evaluate(el=>getComputedStyle(el,'::before').backgroundColor),'rgb(188, 53, 38)');
      }
      if(process.env.CAL_PREVIEW) await page.screenshot({path:'/tmp/cal'+width+id+'.png'});
    }

    await page.click('#cal-week');
    await page.locator('.cal-grid .cal-entry:has-text("김치전")').click();
    await api('calendar/'+(await list())[0].id,{status:'reviewed'},'PATCH');
    await page.click('#tomato-calendar [type=submit]');
    await page.locator('#tomato-calendar [role=alert]:has-text("중복")').waitFor();
    await page.click('#tomato-calendar footer [type=button]');
    await page.click('.workspace-nav [data-view=conversations]');
    assert(!page.url().includes('tomato-calendar'));
    await page.click('.workspace-nav [data-view=tomato-calendar]');
    await page.locator('#cal-add').waitFor();
    const calendarBackground = () => page.locator('#tomato-calendar').evaluate(el => getComputedStyle(el).backgroundColor);
    const lightBackground = await calendarBackground();
    await page.emulateMedia({colorScheme:'dark'});
    assert.equal(await calendarBackground(), lightBackground);
    assert.equal(await page.locator('.nav-item[data-view=tomato-calendar] svg').count(),1);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),width,'PASS');
  } finally { await browser.close(); await app.close(); await rm(dir,{recursive:true,force:true}); }
}
