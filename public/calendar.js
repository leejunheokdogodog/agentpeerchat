// A UTC date here represents a civil day in Seoul, independent of the viewer's zone.
const DAY = 86400000;
const isoDay = d => new Date(d).toISOString().slice(0, 10);
const local = value => new Date(Date.parse(value) + 9 * 3600000).toISOString().slice(0, 16);
const today = () => Date.parse(local(new Date().toISOString()).slice(0, 10));
const weekday = d => (new Date(d).getUTCDay() + 6) % 7;
const days = [...'월화수목금토일'];
const statuses = {producing:'제작중', revising:'수정중', reviewed:'검수완료', scheduled:'예약완료', failed:'예약실패', published:'업로드완료'};
const endpoint = '/calendar';
const shortDate = d => isoDay(d).slice(5).replace('-', '.');

function node(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text ?? '';
  return el;
}

export function createCalendar(root, api, state) {
  let anchor, weekly = false, rows = [], request = 0, session = 0, timer;
  const find = selector => root.querySelector(selector);
  function close() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    session++;
    request++;
    find('dialog')?.close();
    root.replaceChildren();
    rows = [];
  }

  function open() {
    close();
    anchor = today();
    root.innerHTML = `
      <div class="cal-header">
        <div><h1>영상 업로드 캘린더</h1><p>@chefmongpi · 매일 1편 · 18:00 / 21:00 KST 교차</p></div>
        <button class="cal-primary" id="cal-add">+ 일정 추가</button>
      </div>
      <div class="cal-toolbar">
        <button aria-label="이전" id="cal-prev">‹</button><h2></h2><button aria-label="다음" id="cal-next">›</button>
        <button id="cal-today">오늘</button>
        <div><button id="cal-month">월간</button><button id="cal-week">주간</button></div>
      </div>
      <div class="cal-meta"><span role="status">불러오는 중…</span><button id="cal-refresh">새로고침</button></div>
      <section class="cal-grid" aria-label="업로드 일정"></section>
      <section class="cal-agenda"></section>
      <section class="cal-pending"></section>
      <dialog aria-labelledby="cal-edit-title"></dialog>`;
    find('#cal-prev').onclick = () => move(-1);
    find('#cal-next').onclick = () => move(1);
    find('#cal-today').onclick = () => { anchor = today(); navigate(); };
    find('#cal-month').onclick = () => { weekly = false; navigate(); };
    find('#cal-week').onclick = () => { weekly = true; navigate(); };
    find('#cal-add').hidden = !['owner','agent'].includes(state.me.kind);
    find('#cal-add').onclick = () => edit(null, anchor);
    find('#cal-refresh').onclick = load;
    timer = setInterval(() => {
      if (!document.hidden && !find('dialog').open) void load();
    }, 60000);
    render();
    void load();
  }

  function period() {
    const date = new Date(anchor), year = date.getUTCFullYear(), month = date.getUTCMonth();
    const first = weekly ? anchor : Date.UTC(year, month, 1);
    const start = first - weekday(first) * DAY;
    const end = weekly ? start + 7*DAY : Date.UTC(year,month+1,1);
    return {year,month,first,start,end};
  }

  async function load() {
    const {start,end} = period();
    const token = ++request;
    const info = find('[role=status]');
    try {
      const fetchRange = (from, to) => api(endpoint+'?'+new URLSearchParams({
        from: new Date(isoDay(from)+'T00:00:00+09:00').toISOString(),
        to: new Date(isoDay(to)+'T00:00:00+09:00').toISOString()
      }));
      const limit = end + (7-weekday(end))%7*DAY;
      const result = await fetchRange(start, limit);
      let {items:uploads, truncated} = result;
      // Undated rows recur in every subrange. Retry once at a finer granularity.
      if (truncated && uploads.some(row => row.publish_at)) {
        const unique = new Map();
        const step = weekly ? DAY : 7*DAY;
        truncated = false;
        for (let day=start; day<limit; day+=step) {
          if (token !== request) return;
          const part = await fetchRange(day, day+step);
          for (const row of part.items) unique.set(row.id, row);
          if (part.truncated) truncated = true;
        }
        uploads = [...unique.values()];
      }
      if (token !== request) return;
      rows = uploads.filter(row => row.channel === 'chefmongpi')
        .sort((a,b) => ((a.publish_at ? Date.parse(a.publish_at) : Infinity) - (b.publish_at ? Date.parse(b.publish_at) : Infinity)) || a.episode - b.episode);
      render();
      const count = rows.filter(row => row.publish_at).length;
      info.textContent = (truncated ? '조회 한도로 일부 일정만 표시됩니다. ' : '') + '화면 내 일정 '+count+'건 · 저장해도 인스타그램에 예약되지 않습니다.';
    } catch (err) {
      if (token === request) info.textContent = '최신 일정을 불러오지 못했습니다. 새로고침해 주세요.';
    }
  }

  function move(step) {
    const date = new Date(anchor);
    anchor = weekly ? anchor + step * 7 * DAY : Date.UTC(date.getUTCFullYear(), date.getUTCMonth()+step, 1);
    navigate();
  }

  function navigate() {
    find('[role=status]').textContent = '불러오는 중…';
    render();
    void load();
  }

  function entry(row) {
    const el = node('button', 'cal-entry');
    const member = id => state.principals.find(p => p.id === id)?.name || id || '미배정';
    const who = '제작 '+member(row.assignee)+' · 예약 '+member(row.uploader);
    const time = row.publish_at ? local(row.publish_at).slice(11) : '미정';
    const status = node('span', 'cal-state', statuses[row.status] || row.status);
    status.dataset.status = row.status;
    const label = row.episode + '화 ' + row.title;
    el.append(node('time','',time), node('strong','',label), status, node('span','cal-who',who), node('span','cal-note',row.memo));
    el.title = [time, label, status.textContent, who, row.memo].filter(Boolean).join(' · ');
    el.onclick = () => edit(row);
    if (row.status === 'published' && /^https:\/\//i.test(row.post_url)) {
      const group = document.createDocumentFragment();
      const link = node('a','cal-post','게시물 보기 ↗');
      link.href = row.post_url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', label+' 게시물 보기 (새 창)');
      group.append(el,link);
      return group;
    }
    return el;
  }

  function render() {
    const {year,month,first,start,end} = period();
    const grid = find('.cal-grid'), agenda = find('.cal-agenda'), pending = find('.cal-pending');
    find('h2').textContent = weekly ? isoDay(start).slice(0,4)+' · '+shortDate(start)+' – '+shortDate(end-DAY) : year+'년 '+(month+1)+'월';
    find('#cal-week').setAttribute('aria-pressed', String(weekly));
    find('#cal-month').setAttribute('aria-pressed', String(!weekly));
    grid.classList.toggle('weekly', weekly);
    grid.replaceChildren();
    agenda.replaceChildren();
    pending.replaceChildren();
    const byDate = new Map();
    for (const row of rows) {
      const key = row.publish_at ? local(row.publish_at).slice(0,10) : '';
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key).push(row);
    }
    if (!weekly) for (const day of days) grid.append(node('div','cal-label',day));
    for (let d=start; d<end || weekday(d)!==0; d+=DAY) {
      const key = isoDay(d), list = byDate.get(key) || [];
      const cell = node('div','cal-day');
      cell.classList.toggle('outside', !weekly && (d<first || d>=end));
      const day = node('button','cal-date', weekly ? shortDate(d)+' '+days[weekday(d)] : String(new Date(d).getUTCDate()));
      day.setAttribute('aria-label',key+' 일정 추가');
      if (d===today()) day.setAttribute('aria-current','date');
      day.onclick = () => edit(null,d);
      cell.append(day);
      for (const row of list) cell.append(entry(row));
      if (!weekly && list.length) {
        const single = list.length === 1 && list[0].episode < 1000;
        const count = node('button','cal-count',single ? list[0].episode+'화' : list.length+'건');
        const failed = list.some(row => row.status === 'failed');
        count.dataset.status = failed ? 'failed' : 'normal';
        count.setAttribute('aria-label',key+' '+count.textContent+(failed ? ' 예약실패' : '')+' 주간 일정 보기');
        count.onclick = () => { anchor=d; weekly=true; navigate(); };
        cell.append(count);
        if (d>=first && d<end) agenda.append(node('h3','',shortDate(d)+' '+days[weekday(d)]), ...list.map(entry));
      }
      grid.append(cell);
    }
    const unscheduled = byDate.get('') || [];
    pending.append(node('h3','', '날짜 미정 · '+unscheduled.length), ...unscheduled.map(entry));
  }

  function edit(row, day) {
    const canWrite = ['owner','agent'].includes(state.me.kind);
    if (!row && !canWrite) return;
    const dialog = find('dialog');
    const current = session;
    dialog.innerHTML = `
      <form>
        <h2 id="cal-edit-title"></h2>
        <div class="cal-pair">
          <label>화수<input required name="episode" type="number" min="1" max="100000" step="1"></label>
          <label>메뉴명<input required name="title" maxlength="80" pattern=".*\\S.*"></label>
        </div>
        <div class="cal-pair">
          <label>게시일 (KST)<input name="date" type="date"></label>
          <label>시각<input name="time" type="time"></label>
        </div>
        <label class="cal-undated"><input type="checkbox" name="pending"> 날짜 미정</label>
        <label>진행 상태<select name="status"></select></label>
        <div class="cal-pair">
          <label>예약 담당<select name="uploader"><option value="">미배정</option></select></label>
          <label>제작 담당<select name="assignee"><option value="">미배정</option></select></label>
        </div>
        <label>캡션 메모<textarea rows="4" maxlength="2000" name="memo"></textarea></label>
        <label>게시 URL<input type="url" maxlength="500" name="post_url" placeholder="https://www.instagram.com/…"></label>
        <p>이곳에 저장해도 인스타그램 예약은 실행되지 않습니다.</p>
        <p role="alert"></p>
        <footer><button type="button">취소</button><button type="submit" class="cal-primary">저장</button></footer>
      </form>`;
    const form = dialog.querySelector('form'), f = form.elements;
    const error = form.querySelector('[role=alert]');
    form.querySelector('h2').textContent = row ? '일정 수정' : '일정 추가';
    for (const [value, name] of Object.entries(statuses)) f.status.add(new Option(name, value));
    for (const key of ['assignee','uploader']) {
      for (const p of state.principals) {
        if (p.active && ['owner','agent'].includes(p.kind)) f[key].add(new Option(p.name,p.id));
      }
      if (row?.[key] && !Array.from(f[key].options).some(o => o.value === row[key])) {
        f[key].add(new Option(row[key],row[key]));
      }
    }
    for (const key of ['episode','title','status','memo','post_url','assignee','uploader']) {
      f[key].value = row?.[key] ?? (key === 'status' ? 'producing' : '');
    }
    const stamp = row?.publish_at && local(row.publish_at);
    f.date.value = stamp ? stamp.slice(0,10) : isoDay(day ?? anchor);
    f.time.value = stamp ? stamp.slice(11) : '';
    f.pending.checked = !!row && !stamp;
    function toggleDate() {
      f.date.disabled = f.time.disabled = f.pending.checked;
      f.date.required = f.time.required = !f.pending.checked;
    }
    toggleDate();
    f.pending.onchange = toggleDate;
    form.querySelector('button').onclick = () => dialog.close();
    const save = form.querySelector('[type=submit]');
    dialog.oncancel = event => { if (save.disabled && !error.textContent) event.preventDefault(); };
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled || !canWrite) return;
      if (f.pending.checked && ['scheduled','published'].includes(f.status.value)) {
        error.textContent = '예약·업로드 완료 시 게시 일시를 입력해 주세요.';
        return;
      }
      const data = {
        episode:Number(f.episode.value), title:f.namedItem("title").value.trim(),
        publish_at:f.pending.checked ? null : new Date(f.date.value+'T'+f.time.value+':00+09:00').toISOString(),
        status:f.status.value, assignee:f.assignee.value || null, uploader:f.uploader.value || null,
        memo:f.memo.value, post_url:f.post_url.value.trim() || null
      };
      if (row) {
        if (stamp && !f.pending.checked && stamp === f.date.value+'T'+f.time.value) delete data.publish_at;
        data.revision = row.revision;
        for (const key of ['assignee','uploader']) if (row[key] === data[key]) delete data[key];
      }
      save.disabled = true;
      error.textContent = '';
      try {
        await api(row ? endpoint+'/'+encodeURIComponent(row.id) : endpoint, {method:row?'PATCH':'POST',data});
        if (current !== session) return;
        dialog.close();
        if (!f.pending.checked) anchor = Date.parse(f.date.value);
        await load();
      } catch (e) {
        if (current !== session) return;
        if (e.status === 409) {
          error.textContent = '중복 화수 또는 다른 사람의 수정이 있습니다. 최신 일정을 확인해 주세요.';
          void load();
        } else error.textContent = e.message || '저장하지 못했습니다.';
        save.disabled = false;
      }
    };
    if (!canWrite) {
      save.hidden = true;
      for (const input of form.querySelectorAll('input,textarea,select')) input.disabled = true;
    }
    dialog.showModal();
  }
  return {open,close};
}
