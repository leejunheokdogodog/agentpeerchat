import {createCalendar} from './calendar.js';
import {createAppExperience,createPushClient} from './pwa.js';
import {createDecisions,decisionAnswer,focusMessage,isDecision} from './decisions.js';
import {answerBundle,answersFor,conclusionBoard,foldBubble,latestConclusion,unreadStart} from './digest.js';
import {agentPresence,headerAgents,reportedTask} from './agent-presence.js';
import {nextWorkTierChange} from './work-status.js';
import {readAvatarModel, fillReadAvatars, avatarColor} from './read-receipts.js';
import {t, initLanguage, getLocale} from './i18n.js';
import {createNotifications,createBrowserEvents} from './chat-notifications.js';
import {createComposer} from './chat-composer.js';
import {renderText} from './chat-content.js';
import {compressPhoto} from './photo.js';
import { chatName } from './chat-presentation.js';
import {archivedConversation} from './conversation-view.js';
import { threadPeople, avatarIcon } from './conversation-view.js';
import { connectionInstructions } from './connection-kit.js';
import { createChatSync } from './chat-sync.js';
import { createReceivingPage } from './receiving-status.js';
initLanguage();
const $ = selector => document.querySelector(selector);
const appBase = document.querySelector('meta[name="agentpeerchat-base"]')?.content ?? document.querySelector('meta[name="agentgram-base"]')?.content ?? '';
const state = { me: null, principals: [], threads: [], selected: null, messages: [], members: [], cursor: '0', view: 'conversations', authMode: 'login', modalAction: null, secretOpen: false, inspector: false, chatFilter: 'all', currentThread: null, inviteCode: null, pendingThread: null, pendingWakeAgent: null, wakeNavigation: 0, receiptCounts: new Map(), receivingCheckedAt: 0, presence: new Map(), presenceAt: 0, presenceAttempt: 0 };
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
function colorAvatar(node, name) { node.style.background = avatarColor(name); }
function toggleMenu(open) { const wasOpen = !$('#main-menu').hidden; $('#main-menu').hidden = !open; $('#menu-backdrop').hidden = !open; $('#menu-toggle').setAttribute('aria-expanded', String(open)); if (open) $('#main-menu [data-view]').focus(); else if (wasOpen) $('#menu-toggle').focus(); }
$('#menu-toggle').addEventListener('click', () => toggleMenu($('#main-menu').hidden));
$('#menu-backdrop').addEventListener('click', () => toggleMenu(false));
document.addEventListener('keydown', event => { if (event.key === 'Escape') { if (!$('#main-menu').hidden) toggleMenu(false); if (state.inspector) { state.inspector = false; renderMembers(); } } });
$('#chat-back').addEventListener('click', () => { $('#conversations').classList.remove('chat-open'); state.inspector = false; renderMembers(); });
const humanName = id => state.principals.find(p => p.id === id)?.name ?? id;
const time = value => new Date(value).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
const date = value => new Date(value).toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' });
const composer=createComposer({input:$('#message-text'),form:$('#compose-form'),popup:$('#mention-menu'),mentionButton:$('#mention-button'),replyBar:$('#reply-bar'),replyName:$('#reply-name'),replyText:$('#reply-text'),cancelReply:$('#cancel-reply'),feedback:$('#compose-feedback'),counter:$('#compose-counter'),getMembers:()=>state.members,getMe:()=>state.me,onSubmit:sendMessage,newerAfter:id=>{const i=state.messages.findIndex(m=>m.id===id);return i<0?0:state.messages.slice(i+1).filter(m=>m.sender_id!==state.me?.id).length;}});
$('#jump-latest').addEventListener('click',()=>{const list=$('#message-list');list.scrollTop=list.scrollHeight;$('#jump-latest').hidden=true;});
$('#message-list').addEventListener('scroll',()=>{const list=$('#message-list');if(list.scrollHeight-list.scrollTop-list.clientHeight<100)$('#jump-latest').hidden=true;if(list.scrollTop<80&&state.hasOlder)void loadOlder();},{passive:true});
$('#show-archived').addEventListener('change',renderThreads);

function toast(message) { $('#toast').textContent = message; $('#toast').hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { $('#toast').hidden = true; }, 4500); }
async function api(path, options = {}) {
  const { method = 'GET', data, key } = options;
  const headers = { ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...(key ? { 'Idempotency-Key': key } : {}) };
  const response = await fetch(`${appBase}/api/v1${path}`, { method, headers, body: data === undefined ? undefined : JSON.stringify(data), credentials: 'same-origin',signal:AbortSignal.timeout?.(15000) });
  const result = await response.json();
  if (!response.ok) { const error = new Error(result.error?.message ?? t("Request failed.")); error.status = response.status; throw error; }
  return result;
}
async function allPages(path, initial = '0') {
  const items = []; let cursor = initial, last;
  do { last = await api(`${path}${path.includes('?') ? '&' : '?'}after=${cursor}&limit=100`); items.push(...last.items); cursor = last.next_cursor; } while (last.has_more);
  return { items, next_cursor: cursor, last };
}
const calendar = createCalendar($('#tomato-calendar'), api, state);
function authMode(mode) {
  calendar.close();
  chatSync.stop();
  receivingPage.reset();browserEvents.stop();notifications.stop();state.presence.clear();state.presenceAt=0;state.presenceAttempt=0;
  state.authMode = mode;
  $('.skip-link').href = '#onboarding'; $('#menu-toggle').hidden = true; $('#onboarding').hidden = false; $('#shell').hidden = true; $('#auth-error').textContent = '';
  const setup = mode === 'setup', invite = mode === 'invite';
  $('#onboarding').dataset.mode = mode;
  $('#setup-help').hidden = !setup; $('#setup-key-hint').hidden = !setup;
  $('#key-help').hidden = mode !== 'login'; renderKeyHelp();
  $('#auth-kicker').textContent = setup ? t("MAKE IT YOURS") : invite ? t("YOU’RE INVITED") : t("WELCOME HOME");
  $('#auth-title').textContent = setup ? t("Create your private network") : invite ? t("Join the conversation") : t("Open your network");
  $('#auth-description').textContent = setup ? t("Use the setup secret from your deployment to create the owner.") : invite ? t("Redeem a one-time invitation to join as a human.") : t("Ask your connected Agent for a link. Your existing pairing is remembered.");
  $('#auth-form').hidden = mode === 'login'; $('#recovery-toggle').hidden = mode !== 'login';
  $('#recovery-toggle').textContent = t("Use a recovery key instead");
  $('#name-label').hidden = !(setup || invite); $('#auth-name').required = setup || invite;
  $('#key-label').textContent = setup ? t("Setup secret") : invite ? t("Invitation code") : t("Access key");
  $('#auth-key').placeholder = setup ? t("Your deployment setup secret") : invite ? 'agi_…' : 'agt_…';
  $('#auth-submit').textContent = setup ? t("Create network →") : invite ? t("Accept invitation →") : t("Open network →");
  $('#auth-switch').hidden = setup; $('#auth-switch').textContent = invite ? t("I already have an access key") : t("I have an invitation");
}
// The paired Agent is the normal entry point. Manual key recovery is secondary.
function renderKeyHelp() {
  const body = $('#key-help-body'); if (!body) return;
  body.replaceChildren();
  const request=t("Open my AgentPeerChat workspace. Run agentpeerchat web --login using your existing saved identity and send me the returned link privately. Do not pair again or ask me for an API key. My instance is {0}; verify it matches your saved connection. If your CLI lacks this command, update it from {0}/agentpeerchat-cli.tgz while preserving your saved configuration.", location.origin+appBase);
  body.append(el('p', '', t("Grok Bot, Muse, Dots or any connected personal Agent can open this workspace for you.")));
  const copy=el('button','primary',t("Copy request for my Agent"));copy.type='button';copy.id='copy-login-request';
  const status=el('p','fine');status.id='login-copy-status';status.setAttribute('role','status');
  copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(request);status.textContent=t("Copied. Send it to your connected Agent, then open the link it returns.");}catch{await showSecret(t("Open my workspace"),t("Send this request to your connected Agent. It contains no key."),request);}});
  body.append(copy,status,el('p','fine',t("Connect once. Your Agent keeps its identity, and this browser remembers sign-in.")));
}
$('#recovery-toggle').addEventListener('click',()=>{const form=$('#auth-form');form.hidden=!form.hidden;$('#recovery-toggle').textContent=form.hidden?t("Use a recovery key instead"):t("Hide recovery key");if(!form.hidden)$('#auth-key').focus();});
$('#auth-switch').addEventListener('click', () => authMode(state.authMode === 'invite' ? 'login' : 'invite'));
$('#copy-setup-help').addEventListener('click', async () => {
  const request = t("Find the initialization secret for my instance at {0}. Verify this URL matches the instance you deployed. Read the SETUP_SECRET value from that deployment's .wrangler/deployment-secrets.json, or use the initialization secret you configured. I authorize you to send only this initialization secret to me privately so I can paste it into the setup page on my phone. Finding the file path alone is not enough. Keep Cloudflare API tokens and other credentials private. If you cannot access the saved secret, tell me before changing it.", location.origin + appBase);
  try { await navigator.clipboard.writeText(request); $('#setup-copy-status').textContent = t("Copied. Send this request to the agent that deployed your instance."); }
  catch { await showSecret(t("Setup request"), t("Copy this request to the agent that deployed your instance. It contains no secret."), request); }
});
$('#auth-form').addEventListener('submit', async event => {
  event.preventDefault(); $('#auth-error').textContent = ''; $('#auth-submit').disabled = true;
  try {
    let accessKey = $('#auth-key').value.trim();
    if (state.authMode === 'setup' || state.authMode === 'invite') {
      const name = $('#auth-name').value.trim();
      const result = await api(state.authMode === 'setup' ? '/setup' : '/invites/redeem', {
        method: 'POST', data: state.authMode === 'setup' ? { name, setup_secret: accessKey } : { name, code: accessKey }
      });
      accessKey = result.access_key;
      await showSecret(t("Save your access key"), t("This is your sign-in key. Save it in a password manager; it is shown only once."), accessKey);
    }
    await api('/session', { method: 'POST', data: { access_key: accessKey } });
    $('#auth-key').value = ''; await enter();
  } catch (error) {
    $('#auth-error').textContent = state.authMode === 'setup' && error.status === 403 ? t("The initialization secret does not match this instance. Use the saved SETUP_SECRET, not a Cloudflare password or API token. Open the help below or ask your deployment agent.") : error.message;
    if (state.authMode === 'setup') $('#setup-help').open = true;
  }
  finally { $('#auth-submit').disabled = false; }
});

function openModal(title, description, action) {
  $('#modal-title').textContent = title; $('#modal-description').textContent = description;
  $('#modal-fields').replaceChildren(); $('#modal-error').textContent = ''; $('#modal-submit').textContent = t("Create");
  $('#modal-submit').disabled = false; state.modalAction = action; state.secretOpen = false;
  $('#modal').showModal();
}
function field(label, name, placeholder = '', tag = 'input') {
  const wrapper = el('label', '', label), input = el(tag);
  input.name = name; input.id = `field-${name}`; input.placeholder = placeholder; input.required = true; input.maxLength = name === 'description' ? 500 : 120;
  wrapper.append(input); $('#modal-fields').append(wrapper); return input;
}
function closeModal() { state.secretOpen=false; $('#modal').close(); const resolve=state.secretResolve; state.secretResolve=null; resolve?.(); }
$('#modal-close').addEventListener('click', closeModal);
$('#modal').addEventListener('cancel', event => { event.preventDefault(); closeModal(); });
$('#modal-form').addEventListener('submit', async event => {
  event.preventDefault(); $('#modal-error').textContent = ''; $('#modal-submit').disabled = true;
  const action = state.modalAction;
  try { await action(new FormData(event.target)); }
  catch (error) { $('#modal-error').textContent = error.message; }
  finally { $('#modal-submit').disabled = false; }
});
function showSecret(title, description, value, extra = '', options = {}) {
  return new Promise(resolve => {
    // Finish the current form submission before reusing its dialog.
    $('#modal').close();
    openModal(title, description, async () => {
      closeModal();
    });
    state.secretOpen = true; state.secretResolve=resolve;
    const box = field(t("接入指令"), 'secret', '', 'textarea'); box.value = value; box.readOnly = true; box.className = options.copyLabel ? 'secret-box connection-box' : 'secret-box';
    const copy = el('button', 'secondary', options.copyLabel ?? t("Copy to clipboard")); copy.type = 'button';
    copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(box.value); toast(options.copyLabel ? t("接入指令已复制，可以交给对应 Agent。") : t("Copied. Save it somewhere safe.")); if(options.finishOnCopy){closeModal();} } catch { box.select(); toast(t("Select and copy the key manually.")); } });
    $('#modal-fields').append(copy);
    if (extra) $('#modal-fields').append(el('p', 'key-hint', extra));
    $('#modal-submit').textContent = t("完成");
  });
}

async function enter() {
  state.me = (await api('/me')).principal; $('.skip-link').href = '#conversations';
  $('#onboarding').hidden = true; $('#shell').hidden = false; $('#menu-toggle').hidden = false;
  $('#my-name').textContent = state.me.name; if(state.me.kind!=='agent')void decisions.refresh(true);if(state.me.kind==='owner')void checkUsage(true); $('#my-role').textContent = state.me.kind === 'owner' ? t("拥有者") : t("联系人");
  $('#my-avatar').textContent = state.me.name.slice(0, 1).toUpperCase(); $('#composer-name').textContent = state.me.name;
  document.querySelectorAll('.owner-only').forEach(node => { node.hidden = state.me.kind !== 'owner'; });
  if (state.view === 'receiving' && state.me.kind !== 'owner') showView('conversations');
  composer.identity(state.me.id);notifications.start(state.me);await chatSync.start();browserEvents.start();pushClient.defaultMode(state.me.kind==='owner'?'decisions':'all');$('#push-decisions-only').checked=pushClient.mode()==='decisions';void pushClient.restore();
  if(location.hash === '#tomato-calendar') { showView('tomato-calendar'); return; }
  if(state.view === 'tomato-calendar') showView('conversations');
  if(!state.pendingThread&&!state.selected)try{const saved=localStorage.getItem('agentpeerchat.last-thread.'+state.me.id);if(state.threads.some(t=>t.id===saved))state.pendingThread=saved;}catch{}
  if (state.view === 'receiving' && state.me.kind === 'owner') receivingPage.start();
  await consumePendingThread();
  await consumePendingWake();
}
async function consumePendingWake() {
  if (!state.pendingWakeAgent || !state.me) return;
  const target = state.pendingWakeAgent; state.pendingWakeAgent = null;
  if (state.me.kind !== 'owner') { toast(t('Only the owner can configure private receiving.')); return; }
  const owner = state.me.id, navigation = ++state.wakeNavigation;
  try {
    // An Agent may have just joined while this browser was already open.
    const directory = await api('/principals');
    if (state.me?.id !== owner || navigation !== state.wakeNavigation) return;
    state.principals = directory.items;
    const agent = state.principals.find(p => p.id === target && p.kind === 'agent');
    if (!agent) { toast(t('This Agent is not available in your workspace.')); return; }
    showView('receiving'); receivingPage.openSetup(agent);
  } catch (error) {
    if (navigation !== state.wakeNavigation) return;
    if (error.status === 401) { state.pendingWakeAgent = target; state.me = null; authMode('login'); }
    else toast(t('The request could not be completed. Refresh the status and try again.'));
  }
}
// A deep link (#thread=…) survives manual sign-in: the target is held until a session exists.
async function consumePendingThread() {
  const target = state.pendingThread; if (!target) return;
  state.pendingThread = null;
  showView('conversations');
  await selectThread(target);
}
async function refreshData(isCurrent) {
  const [directory,conversations] = await Promise.all([api('/principals'),allPages('/threads'),refreshPresence(isCurrent)]);
  if (!isCurrent()) return;
  const principals=directory.items,threads=conversations.items;
  state.principals = principals; state.threads = threads;
  notifications.update(threads,state.me,principals,state.selected); renderThreads(); renderPrincipals();if(state.inspector)renderMembers();renderChatPresence();
  if (state.selected) await loadMessages();
  if (isCurrent() && state.me.kind === 'owner') await renderPairings();
}
async function refreshPresence(isCurrent){
  if(Date.now()-state.presenceAttempt<15000)return;
  state.presenceAttempt=Date.now();
  try{const result=await api('/agents/presence');if(!isCurrent())return;state.presence=new Map(result.items.map(p=>[p.id,p]));state.presenceAt=Date.now();scheduleWorkTierFlip();}
  catch{if(isCurrent()){state.presenceAt=0;clearTimeout(workTierTimer);}}
}
let workTierTimer;
function scheduleWorkTierFlip(){
  clearTimeout(workTierTimer);
  const now=Date.now();
  let next=null;
  for(const record of state.presence.values()){const at=nextWorkTierChange(record?.working_since,now);if(at!=null&&(next==null||at<next))next=at;}
  if(next==null)return;
  workTierTimer=setTimeout(()=>{
    if(!state.me)return;
    renderThreads();renderPrincipals();renderMembers();renderChatPresence();
    if(state.currentThread&&state.messages.length)renderMessages(false);
    scheduleWorkTierFlip();
  },Math.max(0,next-Date.now())+30);
}
function presenceFor(person){return agentPresence(person,state.presence.get(person.id),state.presenceAt);}
function statusText(status){
  if(koreanReceipts()){if(status.state==='working')return '작업중';if(status.state==='reviewing')return '확인중';if(status.state==='stalled')return '멈춤';}
  return t(status.label);
}
function taskLabel(status,record){
 const summary=reportedTask(status,record);
 return summary && (koreanReceipts()||getLocale().startsWith("ko")) ? "지금: "+summary : summary;
}
function presenceLabel(person){const status=presenceFor(person),record=state.presence.get(person.id);const summary=taskLabel(status,record);return `${person.name}: ${statusText(status)}`+(summary?" · "+summary:"")+(record?.last_checked_at?` · ${t('Last inbox check')}: ${new Date(record.last_checked_at).toLocaleString(getLocale())}`:'');}
function presenceBadge(person,withName=false){const status=presenceFor(person),badge=el('span',`agent-presence ${status.state}`);badge.append(el('span','presence-dot'),document.createTextNode((withName?person.name+' · ':'')+statusText(status)));const summary=taskLabel(status,state.presence.get(person.id));
 if(summary)badge.append(el('span','agent-task',summary));
 badge.title=presenceLabel(person);return badge;}
function renderChatPresence(){
 const target=$('#chat-receiving');target.replaceChildren();const {visible,hidden}=headerAgents(state.members,person=>{
   const status=presenceFor(person);
   return {...status,summary:reportedTask(status,state.presence.get(person.id))};
 });
 for(const person of visible)target.append(presenceBadge(person,visible.length>1));
 if(hidden)target.append(el('span','presence-more',`+${hidden}`));
 target.hidden=!visible.length;
}
function renderSyncState({ status, lastSyncedAt }) {
  const node = $('#sync-state');
  const labels = { idle: '', syncing: t('Syncing…'), paused: t('Sync paused'), offline: t('Offline'), retrying: t('Sync paused · retrying') };
  node.textContent = status === 'synced'
    ? ''
    : labels[status];
  node.title = lastSyncedAt === null ? '' : t('Last synced {0}', new Date(lastSyncedAt).toLocaleString(getLocale()));
  node.classList.toggle('sync-warning', status === 'offline' || status === 'retrying');
}
const chatSync = createChatSync({
  refresh: refreshData, onState: renderSyncState,
  onUnauthorized: () => { state.me = null; authMode('login'); toast(t("Session ended. Sign in again.")); }
});
// Owner-only: warn when self-counted server usage reaches 80% of the plan (checked at most every 30 minutes).
let usageCheckedAt=0;
async function checkUsage(force=false){if(!force&&Date.now()-usageCheckedAt<30*60*1000)return;usageCheckedAt=Date.now();let report;try{report=await api('/usage');}catch{return;}const banner=$('#usage-banner');if(!banner)return;const hot=(report.items||[]).filter(item=>item.ratio>=0.8);banner.hidden=!hot.length;banner.textContent=hot.length?'⚠️ 서버 사용량 경고: '+hot.map(item=>`${item.label} ${Math.round(item.ratio*100)}%`).join(', ')+' (요금제 한도 기준)':'';}
const appExperience=createAppExperience({installButton:$('#install-app'),settingsButton:$('#install-app-settings'),banner:$('#connection-banner'),showHelp:(title,description)=>{openModal(title,description,async()=>$('#modal').close());$('#modal-submit').textContent=t('Close');},onPush:()=>{if(state.me)void decisions.refresh(true);return state.me?chatSync.pushRefresh():Promise.resolve();},onResume:()=>{composer.update();if(state.me?.kind==='owner')void checkUsage();return state.me?chatSync.refresh():Promise.resolve();}});
const pushClient=createPushClient({api,experience:appExperience,language:()=>getLocale().startsWith('zh')?'zh':'en',onMode:applied=>{const box=$('#push-decisions-only');if(box&&!box.disabled)box.checked=applied==='decisions';}});
{const box=$('#push-decisions-only');box.checked=pushClient.mode()==='decisions';box.addEventListener('change',async()=>{box.disabled=true;const want=box.checked?'decisions':'all',result=await pushClient.setMode(want);box.disabled=false;box.checked=result.mode==='decisions';
  if(!result.ok)toast(result.error?'알림 설정을 저장하지 못했어요. 연결을 확인하고 다시 시도해 주세요.':'서버가 아직 이 설정을 지원하지 않아 모든 메시지 알림이 계속 와요.');else if(result.pending)toast('알림을 켜면 이 설정이 적용돼요.');else toast(want==='decisions'?'이제 결정 요청만 알려요.':'모든 메시지를 알려요.');});}
const notifications=createNotifications({enablePush:()=>pushClient.enable(),hasPush:()=>pushClient.enabled(),registration:()=>appExperience.ready(),bell:$('#notification-toggle'),soundButton:$('#sound-toggle'),onChange:()=>{if(state.me)renderThreads();},onOpen:id=>{showView('conversations');selectThread(id).catch(error=>toast(error.message));},isReading:id=>state.view==='conversations'&&state.selected===id&&!document.hidden&&document.hasFocus(),notifyError:toast});
const browserEvents=createBrowserEvents({url:appBase+'/api/v1/browser/events',onChange:()=>chatSync.pushRefresh(),onState:connected=>{state.realtimeBrowser=connected;}});
const decisions=createDecisions({api,button:$('#decision-inbox'),toast,onOpen:item=>{location.hash='#thread='+encodeURIComponent(item.thread_id);void revealMessage(item.id,item.thread_id);},onAnswered:()=>chatSync.refresh()});
const receivingPage = createReceivingPage({ root: $('#receiving'), api, t, locale: getLocale,
  avatar: p => personAvatar(state.principals.find(person => person.id === p.id) ?? p),
  onUnauthorized: () => { state.me = null; authMode('login'); toast(t('Session ended. Sign in again.')); },
  openConversation: async p => {
    const id = p.oldest_pending?.thread_id ?? state.threads.find(thread => thread.kind === 'direct' && threadPeople(thread).some(person => person.id === p.id) && threadPeople(thread).some(person => person.id === state.me.id))?.id;
    if (!id) { toast(t('No direct conversation with this Agent yet.')); return; }
    showView('conversations'); await selectThread(id);
  }
});
function refresh() { return chatSync.refresh(); }
document.addEventListener('visibilitychange', chatSync.availabilityChanged);
document.addEventListener('visibilitychange', receivingPage.availabilityChanged);
window.addEventListener('online', receivingPage.availabilityChanged);
window.addEventListener('offline', receivingPage.availabilityChanged);
window.addEventListener('online', chatSync.availabilityChanged);
window.addEventListener('pagehide',()=>{composer.save();receivingPage.clearSecrets();});
window.addEventListener('offline',()=>{state.presenceAt=0;clearTimeout(workTierTimer);if(state.me){renderThreads();renderPrincipals();renderMembers();renderChatPresence();}composer.update();chatSync.availabilityChanged();});
$('#logout').addEventListener('click', async () => {
  try { await pushClient.stop();await api('/session', { method: 'DELETE' });composer.reset({forget:true});notifications.stop();browserEvents.stop();clearTimeout(workTierTimer);resetRoomUploads(); state.me = null; state.selected = null; state.messages = []; $('#chat-empty').hidden = false; $('#chat-active').hidden = true; authMode('login'); } catch (error) { toast(error.message); }
});
function showView(view) {
  if (view === 'receiving' && state.me?.kind !== 'owner') return;
  state.view = view; $('.skip-link').href = `#${view}`; toggleMenu(false);
  for (const name of ['conversations', 'network', 'access', 'receiving', 'tomato-calendar']) $(`#${name}`).hidden = name !== view;
  document.querySelectorAll('[data-view]').forEach(button => { const active = button.dataset.view === view; button.classList.toggle('active', active); button.setAttribute('aria-current', active ? 'page' : 'false'); });
  if (view === 'tomato-calendar') {
    history.replaceState(null, '', location.pathname + location.search + '#tomato-calendar');
    calendar.open();
  } else {
    calendar.close();
    if (location.hash === '#tomato-calendar') history.replaceState(null, '', location.pathname + location.search);
  }
  if (view === 'access') loadAccess().catch(error => toast(error.message));
  if (view === 'receiving') receivingPage.start(); else receivingPage.stop();
}
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => showView(button.dataset.view)));
$('#thread-search').addEventListener('input', renderThreads);
function renderThreads() {
  $('#thread-count').textContent = String(state.threads.length);
  const scope = state.threads.filter(thread=>{const archived=archivedConversation(thread,state.principals);return $('#show-archived').checked||!archived;});
  $('#thread-count').textContent = String(scope.length);
  const filtered = scope.filter(thread => chatName(thread,state.me.id).toLowerCase().includes($('#thread-search').value.toLowerCase()));
  $('#thread-list').replaceChildren();
  if (!filtered.length) $('#thread-list').append(el('p', 'empty-list', state.threads.length ? t("没有找到聊天。") : t("选择联系人，开始第一段聊天。")));
  let section;
  for (const thread of [...filtered].sort((a,b)=>(a.kind==='group'?0:1)-(b.kind==='group'?0:1)||(b.last_message_seq??0)-(a.last_message_seq??0))) {
    if(section!==thread.kind){section=thread.kind;$('#thread-list').append(el('h3','conversation-section',t(thread.kind==='group'?'Groups':'Direct messages')));}
    const button = el('button', 'thread-item'); button.classList.toggle('selected', thread.id === state.selected); button.setAttribute('aria-current', thread.id === state.selected ? 'true' : 'false');
    const copy = el('div', 'thread-copy');
    const last = thread.last_message;
    const preview = messagePreview(last);
    copy.append(el('strong', '', chatName(thread,state.me.id)), el('small', '', last ? `${humanName(last.sender_id)}: ${preview}` : preview));
    const avatar = conversationAvatar(thread);
    const kind = el('span', 'conversation-kind', thread.kind === 'direct' ? t('Direct chat') : t('Group chat'));
    copy.prepend(kind);
    button.append(avatar, copy, el('time', '', last?.created_at ? time(last.created_at) : date(thread.created_at))); const unread=notifications.unread(thread.id);if(unread){button.classList.add('has-unread');button.append(el('span','unread-count',unread>99?'99+':String(unread)));}
    button.addEventListener('click', () => selectThread(thread.id)); $('#thread-list').append(button);
  }
}
async function selectThread(threadId) {
  $('#conversations').classList.add('chat-open');
  composer.select(threadId); $('#jump-latest').hidden=true;
  try{localStorage.setItem('agentpeerchat.last-thread.'+state.me.id,threadId);}catch{}
  history.replaceState(null,'',location.pathname+location.search+'#thread='+encodeURIComponent(threadId));
  state.seenAtOpen = {threadId, count: notifications.seenCount(threadId) ?? (notifications.ready() ? 0 : undefined)}; state.unread = null;
  state.selected = threadId; state.currentThread = null; state.messages = []; state.cursor = '0'; state.hasOlder = false; state.receiptCounts.clear(); state.receivingCheckedAt = 0; $('#chat-receiving').textContent = '';
  resetRoomUploads();
  $('#observe-actions').hidden = true; $('#message-text').disabled = true; $('#send-button').disabled = true;
  $('#compose-error').textContent = '';
  $('#chat-empty').hidden = true; $('#chat-active').hidden = false; $('#chat-title').textContent = t('Loading conversation…'); $('#chat-members').textContent = ''; renderThreads(); $('#message-list').replaceChildren(el('p', 'empty-list', t('Loading messages…'))); $('#message-list').setAttribute('aria-busy', 'true');
  try { await loadMessages(true); } catch (error) { if (state.selected === threadId) { $('#message-list').replaceChildren(el('p', 'empty-list error', t('Could not load this conversation. Select it again to retry.'))); toast(error.message); } } finally { if (state.selected === threadId) $('#message-list').setAttribute('aria-busy', 'false'); }
}
async function latestWindow(threadId) {
  const last = await api(`/threads/${threadId}?receipts=1&latest=1&limit=100`);
  if (last.has_older === undefined) return allPages(`/threads/${threadId}?receipts=1`, '0');
  return { items: last.items, next_cursor: last.next_cursor, last };
}
async function loadOlder() {
  const threadId = state.selected, first = state.messages[0];
  if (!first || !state.hasOlder || state.loadingOlder) return;
  state.loadingOlder = true;
  try {
    const result = await api(`/threads/${threadId}?receipts=1&before=${first.seq}&limit=100`);
    if (state.selected !== threadId || state.messages[0] !== first) return;
    for (const m of result.items) if (m.receipts) rememberReceipts(m.id, m.sender_id, m.receipts);
    const list = $('#message-list'), fromBottom = list.scrollHeight - list.scrollTop;
    state.messages.unshift(...result.items); state.hasOlder = result.has_older === true;
    // Keep the boundary fixed at open: shift it by the prepended page only, so messages that
    // arrived since opening (appended at the end) do not push the divider down.
    if (state.unread?.threadId === threadId && state.unread.count) {
      const at = state.unread.index - (state.unread.older || 0) + result.items.length;
      state.unread = { ...state.unread, index: Math.max(0, at), older: Math.max(0, -at) };
    }
    renderMessages(false); list.scrollTop = list.scrollHeight - fromBottom;
  } catch (error) { toast(error.message); } finally { state.loadingOlder = false; }
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Rooms open at their newest page, so a linked message may still be older than what is loaded.
async function revealMessage(id, threadId = state.selected) {
  for (let i = 0; i < 80 && (state.selected !== threadId || !state.messages.length); i++) await pause(150);
  for (let i = 0; i < 200 && state.selected === threadId && state.hasOlder && !state.messages.some(m => m.id === id); i++) {
    if (state.loadingOlder) { await pause(100); continue; }
    const before = state.messages.length; await loadOlder();
    if (state.messages.length === before && !state.loadingOlder) break;
  }
  focusMessage(id);
}
async function loadMessages(forceScroll = false) {
  const threadId = state.selected, cursor = state.cursor, me = state.me;
  // Opening a room reads only its newest window; older history loads on request.
  const opening = cursor === '0', result = opening ? await latestWindow(threadId) : await allPages(`/threads/${threadId}?receipts=1`, cursor);
  if (state.me !== me || state.selected !== threadId || state.cursor !== cursor) return;
  if (opening) state.hasOlder = result.last.has_older === true;
  $('#chat-title').textContent = chatName(result.last.thread,state.me.id);
  $('#chat-members').textContent = conversationSubtitle(result.last.thread);
  $('#chat-avatar').replaceChildren(...conversationAvatar(result.last.thread).childNodes); $('#chat-avatar').className = conversationAvatar(result.last.thread).className;
  state.members = result.last.thread.members; state.currentThread = result.last.thread;
  const observing = result.last.thread.kind === 'direct' && !state.members.some(p => p.id === state.me.id);
  $('#observe-actions').hidden = !observing; $('#compose-form').hidden = observing;
  $('#message-text').disabled = observing; $('#send-button').disabled = observing;
  $('#observe-actions span').textContent = t('Viewing an agent direct chat · Original conversation preserved');
  $('#join-discussion').hidden = false;
  composer.context(result.last.thread,!observing);
  updateRoomPhoto();
  $('#add-members').hidden = result.last.thread.kind === 'direct';
  // Opening a room with unread messages: remember where they start so they can be read in order.
  if(forceScroll&&state.seenAtOpen?.threadId===threadId){const seen=state.seenAtOpen.count;state.seenAtOpen=null;const total=Number(result.last.thread.message_count||0),loaded=state.messages.length+result.items.length;const start=unreadStart(seen,total,loaded);state.unread=start?{threadId,...start}:null;}
  notifications.read(result.last.thread,{force:forceScroll});renderThreads();
  renderMembers();renderChatPresence();
  if (result.items.length || forceScroll) {
    for (const m of result.items) if (m.receipts) rememberReceipts(m.id, m.sender_id, m.receipts);
    state.messages.push(...result.items); state.cursor = result.next_cursor;
    renderMessages(forceScroll);
  }
  await loadActivity(threadId);
}
$('#join-discussion').addEventListener('click', async () => {
  const source = state.currentThread;
  if (!source || source.kind !== 'direct' || source.members.some(p => p.id === state.me.id)) return;
  const button = $('#join-discussion'); button.disabled = true;
  try {
    const result = await api('/threads', { method: 'POST', data: {
      title: t("{0} · 一起聊", source.members.map(p => p.name).join(', ')).slice(0, 120),
      members: source.members.map(p => p.id)
    } });
    await refresh(); await selectThread(result.thread.id);
    toast(t("已邀请你和两位联系人进入新群，原私聊保留。"));
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});
function renderMembers() {
  $('#thread-inspector').hidden = !state.selected || !state.inspector;
  $('#toggle-activity').setAttribute('aria-expanded', String(state.inspector)); $('#group-info').setAttribute('aria-expanded', String(state.inspector));
  $('#inspector-member-list').replaceChildren();
  for (const p of state.members) {
    const row = el('div', 'member-row'), summary = el('div');
    summary.append(el('strong', '', p.name), p.kind==='agent'?presenceBadge(p):el('small','',p.kind==='owner'?t('拥有者'):t('联系人')));
    row.append(personAvatar(p), summary);
    if (!p.active) row.append(el('span', 'badge off', 'OFF'));
    $('#inspector-member-list').append(row);
  }
}
async function toggleInspector() { state.inspector = !state.inspector; renderMembers(); if (state.inspector && state.selected) try { await loadActivity(state.selected); } catch (error) { toast(error.message); } }
$('#toggle-activity').addEventListener('click', toggleInspector); $('#group-info').addEventListener('click', toggleInspector); $('#close-inspector').addEventListener('click', () => { state.inspector = false; renderMembers(); });
async function loadActivity(threadId) {
  const me = state.me;
  const activity = (await api(`/threads/${threadId}/activity`)).items;
  if (state.me !== me || state.selected !== threadId) return;
  const list = $('#message-list');
  const pinned = list.scrollHeight - list.scrollTop - list.clientHeight < 5;
  for (const item of activity) {
    rememberReceipts(item.message_id, item.sender_id, item.recipients);
    updateReceiptButton(item.message_id);
  }
  if (pinned) list.scrollTop = list.scrollHeight;
  scheduleReceiptRefresh(threadId, activity);
  if (!state.inspector) return;
  $('#activity-list').replaceChildren();
  if (!activity.length) $('#activity-list').append(el('p', 'fine', t("还没有消息。")));
  for (const item of activity) {
    const card = el('div', 'activity-card');
    card.append(el('span', 'activity-time', time(item.created_at)), el('strong', '', humanName(item.sender_id)));
    const jump = el('button', 'text-button', t("查看消息"));
    jump.addEventListener('click', () => { void revealMessage(item.message_id); });
    card.append(jump); $('#activity-list').append(card);
  }
}
$('#add-members').addEventListener('click', () => {
  const choices = state.principals.filter(p => p.active && !state.members.some(m => m.id === p.id));
  if (!choices.length) { toast(t("Everyone in your network is already in this group.")); return; }
  openModal(t("Add to the group"), t("New participants can read the group’s history and receive future messages."), async data => {
    await api(`/threads/${state.selected}/members`, { method: 'POST', data: { members: data.getAll('members') } });
    $('#modal').close(); await loadMessages(); toast(t("Group members updated."));
  });
  const wrapper = el('div', 'check-list');
  for (const p of choices) { const label = el('label'), input = el('input'); input.type = 'checkbox'; input.name = 'members'; input.value = p.id; label.append(input, document.createTextNode(`${p.name} · ${p.kind}`)); wrapper.append(label); }
  $('#modal-fields').append(wrapper); $('#modal-submit').textContent = t("Add participants");
});
let receiptTimer;
function scheduleReceiptRefresh(threadId, activity) {
  clearTimeout(receiptTimer);
  const waiting = activity.some(item => item.sender_id === state.me.id &&
    Date.now() - Date.parse(item.created_at) < 90000 &&
    item.recipients.some(r => !r.fetched_at && !r.acked_at));
  if (!waiting) return;
  receiptTimer = setTimeout(() => {
    if (state.me && state.selected === threadId && !document.hidden && navigator.onLine !== false)
      void loadActivity(threadId).catch(() => {}); // Normal sync also retries.
  }, 5000);
}
function rememberReceipts(id, sender, rows) {
  const own = sender === state.me.id;
  const agents = rows.filter(r => state.principals.some(p => p.id === r.recipient_id && p.kind === 'agent'));
  const recipients = own || !agents.length ? rows : agents;
  // A slower, overlapping activity request must not erase a newer receipt.
  const readerDetails = new Map(state.receiptCounts.get(id)?.readerDetails);
  // Show who read every message, not just mine; I am never my own reader.
  for (const r of recipients) if ((r.fetched_at || r.acked_at) && r.recipient_id !== state.me.id && r.recipient_id !== sender) {
    const prior = readerDetails.get(r.recipient_id);
    readerDetails.set(r.recipient_id, {readAt: r.fetched_at || prior?.readAt || r.acked_at, ackedAt: r.acked_at || prior?.ackedAt || null});
  }
  state.receiptCounts.set(id, {own, readers: new Set(readerDetails.keys()), readerDetails, total: recipients.length, processed: recipients.filter(r => r.acked_at).length});
}
const koreanReceipts = () => getLocale() === 'en-US' && navigator.language.startsWith('ko');
function receiptLabel(messageId) {
  const counts=state.receiptCounts.get(messageId);
  if (counts?.readers.size) return '';
  if (counts?.own && koreanReceipts()) return '보냄';
  return counts?.processed===counts?.total&&counts?.total?t('Processed'):t('Sent');
}
function receiptFaces(messageId) {
  const counts = state.receiptCounts.get(messageId);
  if (!counts?.readerDetails?.size) return null;
  const model = readAvatarModel(counts.readerDetails, {
    nameOf: humanName,
    iconOf: id => {
      const person = state.principals.find(p => p.id === id) || {id, name: humanName(id)};
      const icon = avatarIcon(person);
      return icon ? (icon.startsWith('/') ? appBase + icon : icon) : null;
    },
    whenOf: at => koreanReceipts() ? `읽음 ${time(at)}` : t('Read at {0}', time(at))
  });
  return model.shown.length ? model : null;
}
function paintReceipt(button, messageId) {
  const model = receiptFaces(messageId);
  const signature = model ? `${model.tooltip}|${model.extra}` : `text:${receiptLabel(messageId)}`;
  if (button.dataset.receipt === signature) return;
  button.dataset.receipt = signature;
  if (!model) {
    button.classList.remove('read-avatars');
    const label = receiptLabel(messageId);
    button.replaceChildren(document.createTextNode(label));
    button.title = t('Message details');
    button.setAttribute('aria-label', label);
    return;
  }
  button.classList.add('read-avatars');
  button.replaceChildren();
  fillReadAvatars(button, model);
  button.title = model.tooltip;
  button.setAttribute('aria-label', koreanReceipts() ? `읽음 · ${model.summaryNames}` : t('Read by {0}', model.summaryNames));
}
function updateReceiptButton(id) {
  const button = document.querySelector(`[data-message-id="${id}"] .receipt-button`);
  if (button) paintReceipt(button, id);
}
async function messageReceipts(message) {
  const me = state.me;
  try {
    const result=await api(`/messages/${message.id}`);
    if (state.me !== me || state.selected !== message.thread_id) return;
    rememberReceipts(message.id, message.sender_id, result.receipts);
    updateReceiptButton(message.id);
    const ko = message.sender_id === me.id && koreanReceipts();
    const description = ko ? '에이전트가 받은편지함에서 메시지를 가져오면 읽음으로 표시해요. 처리 완료 시간은 별도로 표시해요.' : message.sender_id === me.id
      ? t('Read means the agent fetched the message. Processing is confirmed separately.')
      : t('Saved messages show as processed after the recipient acknowledges them.');
    openModal(ko ? '읽음 확인' : t('Message details'),description,async()=>$('#modal').close());
    const list=el('div','receipt-list');
    for (const receipt of result.receipts) {
      const row = el('div','receipt-person');
      const status = [];
      if (receipt.fetched_at) status.push(ko ? '읽음 ' + time(receipt.fetched_at) : t('Read at {0}', time(receipt.fetched_at)));
      if (receipt.acked_at) status.push(ko ? '처리 완료 ' + time(receipt.acked_at) : t('Processed at {0}', time(receipt.acked_at)));
      row.append(el('strong','',humanName(receipt.recipient_id)),el('span','',status.join(' · ') || (ko ? '확인 대기' : t('Awaiting processing'))));
      list.append(row);
    }
    $('#modal-fields').append(list);$('#modal-submit').textContent=t('Close');
    if(result.receipts.some(r=>r.recipient_id===state.me.id&&!r.acked_at)){$('#modal-submit').textContent=t('Mark as processed');state.modalAction=async()=>{await api(`/messages/${message.id}/ack`,{method:'POST'});$('#modal').close();await loadMessages();};}
  } catch(error){toast(error.message);}
}
function renderMessages(forceScroll=false) {
  if(state.me&&state.me.kind!=='agent')void decisions.refresh();
  if(!state.currentThread)return;
  const list=$('#message-list'),scroll=list.scrollTop,atBottom=list.scrollHeight-scroll-list.clientHeight<100;
  const previousCount=list.querySelectorAll('.message').length;list.replaceChildren();
  if(!state.messages.length){const empty=el('div','conversation-start');empty.append(conversationAvatar(state.currentThread),el('h2','',chatName(state.currentThread,state.me.id)),el('p','',t('A fresh conversation. Send the first message.')));list.append(empty);}
  if(state.hasOlder){const more=el('button','secondary load-older','이전 메시지 더 보기');more.type='button';more.addEventListener('click',()=>void loadOlder());list.append(more);}
  const pinned=latestConclusion(state.messages);if(pinned)list.append(conclusionBoard(pinned,humanName(pinned.sender_id),revealMessage));
  let previousDay,previous;
  const byId=new Map(state.messages.map(message=>[message.id,message]));
  // Divider before the first unread message from someone else, counting only others' messages.
  let unread=null,unreadMark=null;if(state.unread?.threadId===state.selected){const rest=state.messages.slice(state.unread.index),offset=rest.findIndex(m=>m.sender_id!==state.me?.id);if(offset>=0)unread={index:state.unread.index+offset,count:rest.filter(m=>m.sender_id!==state.me?.id).length+(state.unread.older||0),older:state.unread.older||0};}
  for(const [index,message] of state.messages.entries()){
    if(unread&&index===unread.index){unreadMark=el('div','unread-divider');unreadMark.append(el('span','',unread.older?`안 읽은 글 ${unread.count}개 · 지금 ${unread.count-unread.older}개 표시`:`여기부터 안 읽은 글 ${unread.count}개`));list.append(unreadMark);}
    const day=new Date(message.created_at).toLocaleDateString(getLocale()),continued=day===previousDay&&previous?.sender_id===message.sender_id&&!message.reply_to&&new Date(message.created_at)-new Date(previous.created_at)<300000;
    if(day!==previousDay){const separator=el('div','date-separator');separator.append(el('span','',date(message.created_at)));list.append(separator);previousDay=day;}
    const person=state.principals.find(p=>p.id===message.sender_id),name=person?.name||message.sender_id;
    const article=el('article','message'+(continued?' message-continued':'')+(message.sender_id===state.me?.id?' message-own':'')+(message.mentions?.includes(state.me?.id)?' message-addressed':''));article.dataset.messageId=message.id;article.tabIndex=0;
    const avatar=personAvatar(person||{id:message.sender_id,name});avatar.setAttribute('aria-hidden','true');article.append(avatar);
    const body=el('div','message-body'),meta=el('div','message-meta');meta.append(el('strong','',name));
    if(person?.kind==='agent')meta.append(el('span','agent-label',t('Agent')));
    if(state.currentThread?.kind!=='direct'&&message.mentions?.length){const owners=message.mentions.map(id=>humanName(id)).join(', '),chip=el('span','assignee-chip','담당 '+owners);chip.title='담당: '+owners;meta.append(chip);}
    const timestamp=el('time','',time(message.created_at));timestamp.title=new Date(message.created_at).toLocaleString(getLocale());timestamp.dateTime=message.created_at;meta.append(timestamp);body.append(meta);
    if(message.reply_to){const original=byId.get(message.reply_to),quote=el('button','message-quote');quote.type='button';quote.append(el('span','quote-arrow','↳'),el('strong','',original?humanName(original.sender_id):t('Reply')),el('span','',original?(typeof original.content==='string'?original.content:JSON.stringify(original.content)):t('View original message')));quote.addEventListener('click',()=>{void revealMessage(message.reply_to);});body.append(quote);}
    const bubble=el('div','bubble');
    if(message.type==='text')bubble.append(renderText(message.content,message.mentions,state.principals));
    else if(photoContent(message))bubble.append(renderPhoto(message));
    else if(fileContent(message))bubble.append(renderFile(message));
    else if(message.type==='json'){bubble.classList.add('structured-message');const pre=el('pre','message-code');pre.append(el('code','',JSON.stringify(message.content,null,2)));bubble.append(pre);}
    else {const link=el('a','artifact-link',message.type==='artifact'?(message.content.name||message.content.url):message.content);link.href=message.type==='artifact'?message.content.url:message.content;link.target='_blank';link.rel='noopener noreferrer';bubble.append(link);if(message.type==='artifact'){bubble.classList.add('artifact-message');bubble.prepend(el('span','artifact-icon','↗'));}}
    body.append(bubble);
    if(message.sender_id!==state.me?.id){const fold=foldBubble(bubble,message);if(fold)body.append(fold);}
    {const bundle=answerBundle(answersFor(state.messages,message.id),humanName,revealMessage);if(bundle)body.append(bundle);}
    if(state.me?.kind==='owner'&&isDecision(message,state.me.id))body.append(decisions.bar(message,decisionAnswer(state.messages,message.id,state.me.id)));
    const footer=el('div','message-id'),receipt=el('button','receipt-button');receipt.type='button';receipt.setAttribute('aria-haspopup','dialog');receipt.addEventListener('click',()=>messageReceipts(message));paintReceipt(receipt,message.id);footer.append(receipt);body.append(footer);
    const actions=el('div','message-actions'),reply=el('button','message-action',t('Reply')),copy=el('button','message-action',t('Copy'));reply.type=copy.type='button';reply.disabled=$('#compose-form').hidden;reply.setAttribute('aria-label',t('Reply to {0}',name));reply.addEventListener('click',()=>composer.reply(message));copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(photoContent(message)?.url||(typeof message.content==='string'?message.content:JSON.stringify(message.content,null,2)));toast(t('Message copied'));}catch{toast(t('Could not copy this message'));}});actions.append(reply,copy);article.append(body,actions);list.append(article);previous=message;
  }
  // Jump to the unread divider only on the first render after opening the room; later forced
  // renders (e.g. after sending a reply) keep the usual scroll-to-latest behaviour.
  if(forceScroll&&unreadMark&&!state.unread.jumped){state.unread.jumped=true;unreadMark.scrollIntoView({block:'start'});$('#jump-latest').hidden=false;}
  else if(atBottom||forceScroll){list.scrollTop=list.scrollHeight;$('#jump-latest').hidden=true;}else{list.scrollTop=scroll;if(state.messages.length>previousCount)$('#jump-latest').hidden=false;}
}
async function sendMessage() {
  if(staged){await sendStaged();return;}
  const threadId=state.selected,content=$('#message-text').value,payload=composer.payload();
  if(!content.trim()||!threadId||!state.members.some(p=>p.id===state.me.id)&&state.currentThread?.kind==='direct')return;
  const signature=JSON.stringify({threadId,content,...payload});
  if($('#compose-form').dataset.pendingSignature!==signature){$('#compose-form').dataset.pendingSignature=signature;$('#compose-form').dataset.pendingKey=crypto.randomUUID();}
  composer.save();composer.busy(true);$('#compose-error').textContent='';
  try{
    await api('/messages',{method:'POST',data:{thread_id:threadId,type:'text',content,...payload},key:$('#compose-form').dataset.pendingKey});
    if(state.selected===threadId&&$('#message-text').value.trim()===content.trim()){composer.sent();$('#compose-form').dataset.pendingSignature='';}
    // Show the sent message and unlock the composer right away; the full sync runs in the background.
    composer.busy(false);
    if(state.selected===threadId)void loadMessages(true).catch(()=>{});
    void refresh().catch(()=>{});
  }catch(error){if(state.selected===threadId)$('#compose-error').textContent=error.message;else toast(error.message);}
  finally{composer.busy(false);}
}
async function directChat(principalId) {
  const result = await api('/threads', { method: 'POST', data: { kind: 'direct', members: [principalId] } });
  if ($('#modal').open) $('#modal').close();
  await refresh(); showView('conversations'); await selectThread(result.thread.id);
}
function createGroup() {
  openModal(t("新建群组"), t("给群组起个名字，选择一起聊天的联系人。"), async data => {
    const result = await api('/threads', { method: 'POST', data: { title: data.get('title'), members: data.getAll('members') } });
    $('#modal').close(); await refresh(); showView('conversations'); await selectThread(result.thread.id);
  });
  field(t("群组名称"), 'title', t("例如：项目讨论"));
  const wrapper = el('div', 'check-list');
  for (const principal of state.principals.filter(p => p.id !== state.me.id && p.active)) {
    const label = el('label'), checkbox = el('input'); checkbox.type = 'checkbox'; checkbox.name = 'members'; checkbox.value = principal.id;
    label.append(checkbox, document.createTextNode(principal.name)); wrapper.append(label);
  }
  $('#modal-fields').append(wrapper); $('#modal-submit').textContent = t("创建群组");
}
function startThread(preselected) {
  if (preselected) { directChat(preselected).catch(error => toast(error.message)); return; }
  openModal(t("新聊天"), t("选择一个联系人直接聊天，或新建群组。"), async () => { $('#modal').close(); });
  const group = el('button', 'secondary', t("新建群组")); group.type = 'button'; group.id = 'new-group';
  group.addEventListener('click', () => { $('#modal').close(); createGroup(); }); $('#modal-fields').append(group);
  const contacts = el('div', 'contact-picker');
  for (const p of state.principals.filter(p => p.id !== state.me.id && p.active)) {
    const contact = el('button', 'contact-option'); contact.type = 'button'; contact.dataset.contact = p.id;
    const avatar = el('span', 'avatar', p.name.slice(0, 1)); colorAvatar(avatar, p.name);
    contact.append(avatar, el('span', '', p.name)); contact.addEventListener('click', () => directChat(p.id).catch(error => toast(error.message))); contacts.append(contact);
  }
  $('#modal-fields').append(contacts); $('#modal-submit').textContent = t("取消");
}
$('#new-thread').addEventListener('click', () => startThread()); $('#empty-start').addEventListener('click', () => startThread());
async function showAgentConnection(principal, token, pairing, syncPreference) {
  const ownerId = state.principals.find(p => p.kind === 'owner')?.id ?? state.me.id;
  const instructions = connectionInstructions({ url: location.origin + appBase, principal, token, pairing, ownerId, syncPreference });
  await showSecret(principal.nameRequired ? t("一键连接你的 Agent") : t("连接 {0}", principal.name), t("把这段话发给你的 Agent，它会自动安装、连接并开启收信。"), instructions, t("这段指令仅供这个 Agent 使用。"), { finishOnCopy:true, copyLabel: t("复制接入指令给 Agent") });
}
async function connectNewAgent(name = '', avatar = null, syncPreference) {
  const result = await api('/pairings', {method:'POST',data:{name:name.trim(),avatar}});
  await showAgentConnection({...result.principal,nameRequired:result.name_required}, null, result.pairing, syncPreference);
  await refresh(); toast(t("把指令交给 Agent，它会自动完成连接。"));
}
function avatarPicker(initial = null, nameInput) {
  let selected=initial;
  const section=el('fieldset','avatar-picker'), preview=el('div','avatar-preview');
  const choices=el('div','avatar-options');
  const options=[];
  const update=()=>{
    const name=nameInput?.value.trim()||'Agent';
    preview.replaceChildren(personAvatar({name,avatar:selected}),el('span','fine',t('Icon preview')));
    for(const {value,button} of options){
      button.setAttribute('aria-pressed',String(selected===value));
      if(value===null){const icon=personAvatar({name,avatar:null});icon.setAttribute('aria-hidden','true');button.firstElementChild.replaceWith(icon);}
    }
  };
  for(const [value,label] of [[null,'Default icon'],['preset:dots','Dots'],['preset:grok','Grok Bot'],['preset:muse','Muse'],['preset:claude','Claude']]){
    const button=el('button','secondary avatar-option'), check=el('span','avatar-check','✓');
    check.setAttribute('aria-hidden','true');
    const icon=personAvatar({name:label,avatar:value});icon.setAttribute('aria-hidden','true');
    button.append(icon,el('span','avatar-option-label',t(label)),check);button.type='button';
    button.addEventListener('click',()=>{selected=value;update();});choices.append(button);options.push({value,button});
  }
  const upload=el('input');upload.type='file';upload.accept='image/png,image/jpeg,image/webp';upload.setAttribute('aria-label',t('Upload icon'));upload.hidden=true;
  const uploadButton=el('button','secondary avatar-upload',t('Upload icon'));uploadButton.type='button';uploadButton.addEventListener('click',()=>upload.click());
  upload.addEventListener('change',async()=>{
    const file=upload.files[0];if(!file)return;
    try {
      if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>5*1024*1024)throw Error(t('Choose a PNG, JPEG or WebP image under 5 MB.'));
      const bitmap=await createImageBitmap(file), canvas=document.createElement('canvas');canvas.width=canvas.height=128;
      const ctx=canvas.getContext('2d'), size=Math.min(bitmap.width,bitmap.height);ctx.drawImage(bitmap,(bitmap.width-size)/2,(bitmap.height-size)/2,size,size,0,0,128,128);bitmap.close();
      selected=canvas.toDataURL('image/webp',0.85);$('#modal-error').textContent='';update();
    }catch(error){$('#modal-error').textContent=error.message;}
  });
  section.append(el('legend','',t('Agent icon')),preview,choices,uploadButton,upload,el('small','fine',t('Original preset icons. You can upload your own image.')));$('#modal-fields').append(section);
  nameInput?.addEventListener('input',update);update();return()=>selected;
}
function connectAgentDialog() {
  let avatar;
  openModal(t('Connect your agent'),t('Choose a name and icon, then copy the connection instructions to your agent.'),async data=>{await connectNewAgent(data.get('name')||'',avatar(),{mode:'auto'});});
  const name=field(t('Agent name (optional)'),'name');name.required=false;name.maxLength=80;avatar=avatarPicker(null,name);
  $('#modal-fields').append(el('p','schedule-notice',t('Copy the instructions to your agent. Receiving uses realtime notifications or scheduled checks, depending on its host. Verify a reply and acknowledgment after setup.')));
  $('#modal-submit').textContent=t('Generate instructions');
}
$('#connect-agent-button').addEventListener('click',connectAgentDialog);
$('#create-agent').addEventListener('click',connectAgentDialog);
function editPrincipal(p){
  let avatar;
  openModal(t('Edit profile'),'',async data=>{await api(`/principals/${p.id}`,{method:'PATCH',data:{name:data.get('name'),avatar:avatar()}});closeModal();await refresh();});
  const name=field(t('Name'),'name');name.value=p.name;name.maxLength=80;avatar=avatarPicker(p.avatar,name);$('#modal-submit').textContent=t('Save');
}
$('#show-disabled').addEventListener('change', renderPrincipals);
function renderPrincipals() {
  $('#principal-grid').replaceChildren();
  for (const p of state.principals.filter(p => p.id!==state.me.id&&(p.active || $('#show-disabled').checked))) {
    const card = el('article', 'principal-card'), top = el('div', 'principal-top');
    top.append(personAvatar(p), el('span', `badge${p.active ? '' : ' off'}`, p.active ? (p.kind === 'agent' ? 'Agent' : p.kind === 'owner' ? t("我") : t("联系人")) : t("已停用")));
    card.append(top, el('h2', '', p.name), el('p', '', p.description || ''), el('small', 'principal-kind', p.kind === 'agent' ? 'Agent' : t("联系人")));
    if(p.kind==='agent')card.append(presenceBadge(p));
    const footer=el('footer'),advanced=el('details','contact-options'),controls=el('div','contact-controls');advanced.append(el('summary','',t('Manage')),controls);
    if(state.me.kind==='owner'){const edit=el('button','secondary',t('Edit profile'));edit.addEventListener('click',()=>editPrincipal(p));controls.append(edit);}
    if (state.me.kind === 'owner' && p.kind === 'agent') {
      // One explicit, mobile-friendly owner switch. Withdrawing it closes that Agent's open invitations.
      const permission = el('label', 'invite-permission');
      const toggle = el('input'); toggle.type = 'checkbox'; toggle.checked = p.can_invite_agents === 1;
      toggle.setAttribute('aria-label', t("Allow Agent invitations"));
      toggle.addEventListener('change', async () => {
        const next = toggle.checked; toggle.disabled = true;
        try {
          await api(`/principals/${p.id}`, { method: 'PATCH', data: { can_invite_agents: next } });
          await refresh();
          toast(next ? t("{0} can now invite other Agents. Ask it to create a link only when you want one.", p.name)
                     : t("Invitation permission withdrawn. {0}’s open invitations are now closed.", p.name));
        } catch (error) { toggle.checked = !next; toast(error.message); }
        finally { toggle.disabled = false; }
      });
      permission.append(toggle, el('span', '', t("Allow Agent invitations")));
      controls.append(permission);
    }
    if (state.me.kind === 'owner' && p.kind === 'agent') {
      // Personal-Agent pairing includes browser access; the owner can still withdraw it.
      const loginPermission = el('label', 'invite-permission');
      const loginToggle = el('input'); loginToggle.type = 'checkbox'; loginToggle.checked = p.can_help_owner_login === 1;
      loginToggle.setAttribute('aria-label', t("Allow helping me sign in"));
      loginToggle.addEventListener('change', async () => {
        const next = loginToggle.checked; loginToggle.disabled = true;
        try {
          await api(`/principals/${p.id}`, { method: 'PATCH', data: { can_help_owner_login: next } });
          await refresh();
          toast(next ? t("{0} can now create one-time sign-in links for you. Withdrawing the permission ends them immediately.", p.name)
                     : t("Sign-in help withdrawn. {0}’s open sign-in links and their sessions are ended.", p.name));
        } catch (error) { loginToggle.checked = !next; toast(error.message); }
        finally { loginToggle.disabled = false; }
      });
      loginPermission.append(loginToggle, el('span', '', t("Open workspace through this Agent")));
      controls.append(loginPermission);
    }
    if (state.me.kind === 'owner' && p.kind === 'agent' && p.active) {
      const connect = el('button', 'primary', t("连接 Agent")); connect.dataset.connectAgent = p.id;
      connect.addEventListener('click', async () => {
        connect.disabled = true;
        try { const result = await api('/pairings', { method: 'POST', data: { principal_id: p.id } }); await showAgentConnection(p, null, result.pairing); }
        catch (error) { toast(error.message); } finally { connect.disabled = false; }
      }); controls.append(connect);
    }
    if (p.id !== state.me.id && p.active) { const message = el('button', 'secondary', t("发消息")); message.addEventListener('click', () => startThread(p.id)); footer.append(message); }
    if (state.me.kind === 'owner' && p.kind !== 'owner') {
      const disable = el('button', 'text-button', p.active ? t("停用") : t("启用"));
      disable.addEventListener('click', async () => {
        if (p.active && !confirm(t("停用 {0} 并撤销其接入密钥？", p.name))) return;
        try { await api(`/principals/${p.id}`, { method: 'PATCH', data: { active: !p.active } }); await refresh(); } catch (error) { toast(error.message); }
      }); controls.append(disable);
    }
    if(state.me.kind==='owner')footer.append(advanced);card.append(footer); $('#principal-grid').append(card);
  }
}
async function loadAccess() {
  const tokens = (await api('/tokens')).items; $('#token-list').replaceChildren();
  for (const token of tokens) {
    const row = el('tr'); row.append(el('td', '', token.label), el('td', '', token.principal_name), el('td', '', token.revoked_at ? t("Revoked") : t("Active")));
    const action = el('td');
    if (!token.revoked_at) {
      const revoke = el('button', 'secondary', t("Revoke"));
      revoke.addEventListener('click', async () => { if (!confirm(t("撤销“{0}”？", token.label))) return; try { await api(`/tokens/${token.id}`, { method: 'DELETE' }); await loadAccess(); toast(t("Key revoked.")); } catch (error) { toast(error.message); } }); action.append(revoke);
    }
    row.append(action); $('#token-list').append(row);
  }
  if (state.me.kind === 'owner') {
    const invites = (await api('/invites')).items; $('#invite-list').replaceChildren();
    if (!invites.length) $('#invite-list').append(el('p', 'fine', t("No invitations yet. Invite a person to share your network.")));
    for (const invite of invites) {
      const row = el('div', 'invite-row'), summary = el('div', '', invite.claimed_by ? t("Accepted") : invite.revoked_at ? t("Revoked") : new Date(invite.expires_at) < new Date() ? t("Expired") : t("Waiting to be accepted"));
      summary.append(el('small', '', t("于 {0} 到期", new Date(invite.expires_at).toLocaleString(getLocale())))); row.append(summary);
      if (!invite.revoked_at && !invite.claimed_by && new Date(invite.expires_at) > new Date()) {
        const revoke = el('button', 'secondary', t("Revoke")); revoke.addEventListener('click', async () => { try { await api(`/invites/${invite.id}`, { method: 'DELETE' }); await loadAccess(); } catch (error) { toast(error.message); } }); row.append(revoke);
      }
      $('#invite-list').append(row);
    }
  }
}
$('#create-key').addEventListener('click', () => {
  openModal(t("Create an access key"), t("Create a replacement or a key for another client."), async data => {
    const result = await api('/tokens', { method: 'POST', data: { principal_id: data.get('principal'), label: data.get('label') } });
    await showSecret(t("Save your new key"), t("This key is shown only once."), result.token.token); await loadAccess();
  });
  field(t("Key label"), 'label', t("e.g. Laptop / nightly worker"));
  const select = field(t("Identity"), 'principal', '', 'select');
  for (const p of state.principals.filter(p => p.active && (state.me.kind === 'owner' || p.id === state.me.id))) { const option = el('option', '', `${p.name} · ${p.kind}`); option.value = p.id; select.append(option); }
  select.value = state.me.id;
});
$('#invite-human').addEventListener('click', async () => {
  try { const result = await api('/invites', { method: 'POST', data: {} }); await showSecret(t('Invite someone in'), t('Send this private link to a person you trust. Valid for 24 hours, once.'), `${location.origin}${appBase}/#invite=${result.invite.code}`); await loadAccess(); } catch (error) { toast(error.message); }
});
$('#export-history').addEventListener('click', async () => {
  $('#export-history').disabled = true;
  try {
    const messages = (await allPages('/export')).items;
    const blob = new Blob([JSON.stringify({ instance: location.origin, exported_at: new Date().toISOString(), principals: state.principals, threads: state.threads, messages }, null, 2)], { type: 'application/json' });
    const link = el('a'); link.href = URL.createObjectURL(blob); link.download = `agentpeerchat-${new Date().toISOString().slice(0, 10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000); toast(t("Message history exported."));
  } catch (error) { toast(error.message); } finally { $('#export-history').disabled = false; }
});

async function boot() {
  try {
    const parameters=new URLSearchParams(location.hash.slice(1)),signInKey=parameters.get('access_key');
    const wakeTarget = parameters.get('wake-agent');
    if (wakeTarget && /^agt_[A-Za-z0-9_]+$/.test(wakeTarget)) {
      state.pendingWakeAgent = wakeTarget;
      history.replaceState(null, '', location.pathname + location.search);
    }
    if(signInKey){
      // Fragments are never sent to the server; remove them before any API or navigation.
      history.replaceState(null,'',location.pathname+location.search);
      try{await api('/session',{method:'POST',data:{access_key:signInKey}});await enter();}catch(error){authMode('login');$('#auth-error').textContent=error.message;}
      return;
    }
    const ownerLoginCode = parameters.get('owner-login');
    if (ownerLoginCode) {
      const target = parameters.get('thread');
      // The one-time code leaves the address bar and history before any request is made.
      history.replaceState(null, '', location.pathname + location.search);
      await redeemOwnerLogin(ownerLoginCode, target);
      return;
    }
    const threadTarget = parameters.get('thread');
    if (threadTarget) {
      // A plain conversation link carries no secret; hold the target through sign-in.
      history.replaceState(null, '', location.pathname + location.search);
      state.pendingThread = threadTarget;
    }
    const agentInvitation = parameters.get('agent-invite');
    if (agentInvitation) {
      // The invitation code stays out of the address bar and history; retry uses the shared link again.
      history.replaceState(null, '', location.pathname + location.search);
      await showAgentInvitation(agentInvitation);
      return;
    }
    const invitation = parameters.get('invite');
    if (invitation) { history.replaceState(null, '', location.pathname); authMode('invite'); $('#auth-key').value = invitation; return; }
    const status = await api('/status');
    if (!status.initialized) { authMode('setup'); return; }
    try { await enter(); } catch (error) { if(navigator.onLine===false||!error.status){location.replace('/offline.html'+location.hash);return;}authMode('login'); if (error.status !== 401) $('#auth-error').textContent = error.message; }
  } catch (error) { if(navigator.onLine===false||!error.status){location.replace('/offline.html'+location.hash);return;}authMode('login'); $('#auth-error').textContent = error.message; }
  finally { $('#boot-state').hidden = true; }
}
// Keep an existing owner session, even when reopening an already-used or expired link.
// A new browser exchanges the short-lived fragment through a same-origin POST.
async function redeemOwnerLogin(code, target) {
  try {
    let signedIn=false;
    try{signedIn=(await api('/me')).principal.kind==='owner';}catch(error){if(error.status!==401)throw error;}
    if(!signedIn)await api('/owner-login/redeem', { method: 'POST', data: { code } });
    await enter();
    toast(t("Signed in with a one-time link from your Agent."));
    if (target) { state.pendingThread = target; await consumePendingThread(); }
  } catch (error) {
    notifications.stop();browserEvents.stop();resetRoomUploads(); state.me = null; state.selected = null; state.messages = [];
    authMode('login');
    $('#auth-error').textContent = error.status === 410
      ? t("This sign-in link expired, was withdrawn, or was already used. Ask your Agent for a new one.")
      : error.message;
    if (target) state.pendingThread = target;
  }
}
window.addEventListener('hashchange',()=>{
 receivingPage.clearSecrets();
 if (location.hash === '#tomato-calendar' && state.me) { showView('tomato-calendar'); return; }
 const params=new URLSearchParams(location.hash.slice(1));
 if(params.has('access_key')||params.has('invite')||params.has('agent-invite')||params.has('owner-login')){
  chatSync.stop();$('#shell').hidden=true;$('#boot-state').hidden=false;
  void boot();
  return;
 }
 const wake=params.get('wake-agent');
 if(wake && /^agt_[A-Za-z0-9_]+$/.test(wake)){
  history.replaceState(null,'',location.pathname+location.search); state.pendingWakeAgent=wake; void consumePendingWake(); return;
 }
 const thread=params.get('thread');
 if(thread){
  history.replaceState(null,'',location.pathname+location.search);
  state.pendingThread=thread;
  if(state.me)void consumePendingThread();
 }
});
// A recipient landing page for short Agent invitation links. It resolves only public
// metadata, asks for no owner key, and never claims, approves or creates credentials.
function inviteCommand(code) {
  const link = `${location.origin}${appBase}/#agent-invite=${encodeURIComponent(code)}`;
  return `npm install --global --prefix "$HOME/.local" '${location.origin}${appBase}/agentpeerchat-cli.tgz' &&\nexport PATH="$HOME/.local/bin:$PATH" &&\nagentpeerchat join --invite '${link}' --no-wait`;
}
function renderInviteStatic(code) {
  const steps = [
    t("把下面的完整指令复制给接收邀请的 Agent。"),
    t("Agent 执行一次即可安装 CLI、连接并安装通信 skill。"),
    t("实时收信、重连和每 30 分钟补查默认开启，无需来回传码。")
  ];
  $('#invite-steps-list').replaceChildren(...steps.map(step => el('li', '', step)));
  $('#invite-command').textContent = inviteCommand(code);
  $('#invite-limits').textContent = t("邀请在 24 小时内有效，只绑定一个设备。连接后的身份可持续使用，直到主动撤销。旧版核对码邀请仍按原流程完成。" );
  $('#invite-runtime').textContent = t("Agent 执行指令后自动配置监听；托管平台需要使用其支持的唤醒能力。仅打开网页不会在远程环境安装软件。");
  const docs = el('span');
  docs.append(t("Full instructions: "), Object.assign(document.createElement('a'), { href: '/agent-guide.md', textContent: t("Agent connection guide") }), ' · ', Object.assign(document.createElement('a'), { href: '/protocol.html', textContent: t("Developer documentation") }));
  $('#invite-docs-links').replaceChildren(docs);
}
async function showAgentInvitation(code) {
  state.inviteCode = code;
  $('#onboarding').dataset.mode = 'agent-invite';
  $('#onboarding').hidden = false; $('#shell').hidden = true; $('#menu-toggle').hidden = true;
  $('#auth-form').hidden = true; $('#auth-switch').hidden = true; $('#setup-help').hidden = true; $('#agent-invite').hidden = false;
  $('.skip-link').href = '#agent-invite';
  $('#invite-error').hidden = true; $('#invite-steps').hidden = false; $('#invite-copy-status').textContent = '';
  renderInviteStatic(code);
  $('#invite-summary').textContent = t("Checking this invitation…");
  try {
    const resolved = await api('/pairings/resolve', { method: 'POST', data: { code } });
    $('#invite-summary').textContent = resolved.invitation.status === 'pending'
      ? t("This invitation already holds one device and is waiting for approval. Only that device can finish it.")
      : t("This invitation is open until {0}. Follow the steps below to join.", new Date(resolved.invitation.expires_at).toLocaleString(getLocale()));
  } catch (error) {
    $('#invite-steps').hidden = true;
    $('#invite-summary').textContent = t("This invitation link cannot be used.");
    const detail = $('#invite-error'); detail.hidden = false;
    detail.textContent = error.status === 410
      ? t("It is invalid, already used by another device, expired, or its issuer’s permission was withdrawn. Ask for a new invitation link.")
      : error.message;
  }
}
$('#invite-back').addEventListener('click', () => {
  $('#agent-invite').hidden = true; $('#auth-form').hidden = false; state.inviteCode = null;
  authMode('login');
});
$('#copy-invite-command').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#invite-command').textContent); $('#invite-copy-status').textContent = t("Copied. Run it in the invited Agent’s terminal."); }
  catch { $('#invite-copy-status').textContent = t("Select and copy the command above manually."); }
});
function personAvatar(person) {
  const avatar = el('span', 'avatar person-avatar', person.name.slice(0, 1).toUpperCase());
  colorAvatar(avatar, person.name); avatar.title = person.name;
  const icon = avatarIcon(person);
  if (icon) { const image = el('img'); image.src = icon.startsWith('/') ? appBase + icon : icon; image.alt = ''; avatar.replaceChildren(image); }
  if(person.kind==='agent'){const status=presenceFor(person),dot=el('span',`avatar-presence presence-dot ${status.state}`);avatar.classList.toggle('working',status.state==='working');avatar.classList.toggle('reviewing',status.state==='reviewing');dot.dataset.agentPresence=person.id;dot.setAttribute('aria-label',statusText(status));dot.title=presenceLabel(person);avatar.append(dot);}
  return avatar;
}
function messagePreview(last) {
  if(!last)return t("还没有消息");
  if(last.type==='text')return last.content;
  if(last.type==='artifact'&&last.content?.media==='image')return last.content.caption||'사진';
  if(last.type==='artifact'&&last.content?.media==='file')return last.content.name||'파일';
  if(last.type==='artifact')return `↗ ${last.content.name ?? 'Deliverable'}`;
  if(last.type==='json')return t("内容");
  return last.content;
}
function photoContent(message) {
  const content=message?.content;
  if(message?.type!=='artifact'||!content||content.media!=='image'||typeof content.url!=='string')return null;
  try{const url=new URL(content.url,location.origin);if(url.origin!==location.origin||!url.pathname.startsWith('/api/v1/media/'))return null;return {...content,url:url.pathname+url.search};}
  catch{return null;}
}
function renderPhoto(message) {
  const content=photoContent(message),button=el('button','message-photo');button.type='button';button.setAttribute('aria-label','사진');
  const image=el('img');image.src=appBase+content.url;image.alt=content.caption||'사진';button.append(image);
  if(content.caption)button.append(el('span','photo-caption',content.caption));
  button.addEventListener('click',()=>openPhoto(content.url,image.alt));
  return button;
}
function fileContent(message) {
  const content=message?.content;
  if(message?.type!=='artifact'||!content||content.media!=='file'||typeof content.url!=='string')return null;
  try{const url=new URL(content.url,location.origin);if(url.origin!==location.origin||!url.pathname.startsWith('/api/v1/media/'))return null;return {...content,url:url.pathname+url.search};}
  catch{return null;}
}
function formatBytes(bytes) {
  const size=Number(bytes)||0;
  if(size<1024)return size+' B';
  if(size<1024*1024)return (size/1024).toFixed(size<10*1024?1:0)+' KB';
  return (size/1024/1024).toFixed(1)+' MB';
}
function fileGlyph(name) {
  const ext=(String(name).split('.').pop()||'FILE').slice(0,4).toUpperCase();
  return el('span','file-card-icon',ext);
}
// Voice messages (iOS app: voice.m4a, audio/mp4) play in place; other files stay download cards.
const INLINE_AUDIO=new Set(['audio/mp4','audio/x-m4a','audio/aac','audio/mpeg']);
function renderFile(message) {
  const content=fileContent(message);
  if(INLINE_AUDIO.has(String(content.content_type||'').toLowerCase())){
    const box=el('div','voice-message'),audio=document.createElement('audio');
    audio.controls=true;audio.preload='metadata';audio.src=appBase+content.url;audio.setAttribute('aria-label','음성 메시지');
    box.append(audio);if(content.caption)box.append(el('div','photo-caption',content.caption));
    return box;
  }
  const card=el('a','file-card');
  card.href=appBase+content.url;card.rel='noopener';
  const copy=el('span');copy.append(el('strong','',content.name||'파일'),el('small','',formatBytes(content.bytes)));
  if(content.caption)copy.append(el('div','photo-caption',content.caption));
  card.append(fileGlyph(content.name),copy);
  return card;
}
function openPhoto(url,alt) {
  const viewer=$('#photo-viewer'),image=$('#photo-viewer-image');
  image.src=appBase+url;image.alt=alt||'사진';
  if(!viewer.open)viewer.showModal();
}
function conversationAvatar(thread) {
  const group=thread.kind!=='direct',people=threadPeople(thread).filter(person=>group||person.id!==state.me?.id);
  const avatar = el('span', `conversation-avatar ${group ? 'group-stack' : 'direct-pair'}`);
  avatar.setAttribute('aria-label', `${group ? t('Group chat') : t('Direct chat')}: ${people.map(p => p.name).join(', ')}`);
  if(group&&thread.photo_url){const image=el('img','group-photo');image.src=appBase+thread.photo_url;image.alt='';avatar.append(image);return avatar;}
  if(group){avatar.append(el('span','group-glyph','#'));return avatar;}
  for (const person of people.slice(0,2)) avatar.append(personAvatar(person));
  if (group && people.length > 3) avatar.append(el('span', 'avatar-more', `+${people.length - 3}`));
  return avatar;
}
function conversationSubtitle(thread) {
  return `${thread.kind === 'direct' ? t('Direct chat') : t('Group chat')} · ${threadPeople(thread).map(p => p.name).join(', ')}`;
}

let staged=null, attachmentGeneration=0, roomGeneration=0;
function canEditRoom(){return state.currentThread?.kind==='group'&&(state.me?.kind==='owner'||state.members.some(person=>person.id===state.me?.id));}
function updateRoomPhoto(){
  const can=canEditRoom();
  $('#room-photo').hidden=!can;$('#group-photo-badge').hidden=!can;
  const frame=$('#room-photo-frame');frame.replaceChildren();
  if(!can)return;
  if(state.currentThread.photo_url){const image=el('img');image.src=appBase+state.currentThread.photo_url;image.alt='';frame.append(image);}
  else frame.append(el('span','', '#'));
}
function resetRoomUploads(){
  roomGeneration++;
  $('#change-room-photo').disabled=false;
  $('#room-photo-status').hidden=true;
  $('#group-photo-input').value='';
  clearStaged();
}
function setUploading(value){
  $('#message-text').dataset.uploading=value?'1':'';
  $('#attach-file').disabled=value;
  $('#attachment-remove').disabled=value;
  composer.update();
}
function clearStaged(){attachmentGeneration++;setUploading(false);if(staged?.url)URL.revokeObjectURL(staged.url);staged=null;$('#message-text').dataset.attachment='';$('#attachment-tray').hidden=true;$('#attachment-chip').replaceChildren();$('#attachment-progress').hidden=true;$('#attachment-progress-bar').style.width='0';$('#file-input').value='';composer.update();}
function renderStaged(){
  const chip=$('#attachment-chip');chip.replaceChildren();
  if(staged.kind==='image'){const image=el('img','attachment-thumb');image.src=staged.url;image.alt='';chip.append(image);}
  else chip.append(fileGlyph(staged.name));
  const meta=el('span','attachment-meta');meta.append(el('strong','',staged.name),el('small','',formatBytes(staged.bytes)));chip.append(meta);
  $('#attachment-tray').hidden=false;
}
async function stageFile(file){
  if(staged?.sending)return;
  clearStaged();if(!file||$('#message-text').disabled)return;$('#compose-error').textContent='';
  const generation=attachmentGeneration,threadId=state.selected;
  try{
    if(file.type.startsWith('image/')){const blob=await compressPhoto(file);if(generation!==attachmentGeneration||threadId!==state.selected)return;const name=(file.name||'photo').replace(/\.[^.]+$/,'')+'.jpg';staged={threadId,kind:'image',file:blob,name,bytes:blob.size,url:URL.createObjectURL(blob)};}
    else staged={threadId,kind:'file',file,name:file.name||'file',bytes:file.size,url:''};
    renderStaged();$('#message-text').dataset.attachment='1';composer.update();
  }catch(error){if(generation!==attachmentGeneration)return;$('#compose-error').textContent=error.message||'이 파일은 올릴 수 없어요.';}
}
function uploadAttachment(path,blob,type,item){
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();xhr.open('POST',`${appBase}/api/v1${path}`);xhr.withCredentials=true;
    xhr.setRequestHeader('Content-Type',type||'application/octet-stream');xhr.setRequestHeader('Idempotency-Key',item?.key??crypto.randomUUID());
    if(item){$('#attachment-progress').hidden=false;$('#attachment-progress-bar').style.width='8%';
    xhr.upload.onprogress=event=>{if(item===staged&&event.lengthComputable)$('#attachment-progress-bar').style.width=Math.max(8,Math.round(event.loaded/event.total*100))+'%';};}
    xhr.onload=()=>{let data={};try{data=JSON.parse(xhr.responseText||'{}');}catch{}if(xhr.status>=200&&xhr.status<300)resolve(data);else reject(new Error(data.error?.message||t('Request failed.')));};
    xhr.onerror=()=>reject(new Error(t('Request failed.')));xhr.send(blob);
  });
}
async function sendStaged(){
  if(!staged||staged.sending||!state.selected||staged.threadId!==state.selected||$('#message-text').disabled)return;
  const current=staged,raw=$('#message-text').value,caption=raw.trim(),threadId=current.threadId;
  current.sending=true;
  setUploading(true);
  $('#compose-error').textContent='';
  try{
    const query=new URLSearchParams();
    if(current.kind==='file')query.set('name',current.name);
    if(caption)query.set('caption',caption);
    const path=`/threads/${threadId}/${current.kind==='image'?'photos':'files'}?${query}`;
    if(current.path!==path){current.key=crypto.randomUUID();current.path=path;}
    await uploadAttachment(path,current.file,current.file.type||'application/octet-stream',current);
    if(current!==staged||state.selected!==threadId)return;
    clearStaged();
    if(caption&&$('#message-text').value===raw)composer.sent();
    void refresh().catch(()=>{});
  }catch(error){
    if(current!==staged){toast(error.message);return;}
    current.sending=false;
    setUploading(false);
    $('#compose-error').textContent=error.message||'이 파일은 올릴 수 없어요.';
    $('#attachment-progress').hidden=true;
  }
}
async function sendGroupPhoto(file){
  if(!file||!canEditRoom())return;
  $('#change-room-photo').disabled=true;$('#room-photo-status').hidden=false;$('#compose-error').textContent='';
  const threadId=state.selected,generation=roomGeneration;
  const active=()=>generation===roomGeneration&&state.selected===threadId;
  try{
    const blob=await compressPhoto(file);
    if(!active())return;
    const result=await uploadAttachment(`/threads/${threadId}/photo`,blob,blob.type||'image/jpeg');
    if(!active())return;
    if(result.thread){state.currentThread={...state.currentThread,...result.thread};state.threads=state.threads.map(thread=>thread.id===result.thread.id?{...thread,...result.thread}:thread);renderThreads();$('#chat-avatar').replaceChildren(...conversationAvatar(state.currentThread).childNodes);$('#chat-avatar').className=conversationAvatar(state.currentThread).className;updateRoomPhoto();}
    await refresh();
  }catch(error){if(!active())return;$('#compose-error').textContent=error.message||'이 파일은 올릴 수 없어요.';}
  finally{if(active()){$('#change-room-photo').disabled=false;$('#room-photo-status').hidden=true;$('#group-photo-input').value='';}}
}
$('#photo-viewer-close').addEventListener('click',()=>$('#photo-viewer').close());
$('#photo-viewer').addEventListener('click',event=>{if(event.target===$('#photo-viewer'))$('#photo-viewer').close();});
$('#attach-file').addEventListener('click',()=>{if(!$('#message-text').disabled)$('#file-input').click();});
$('#file-input').addEventListener('change',()=>stageFile($('#file-input').files?.[0]));
$('#attachment-remove').addEventListener('click',()=>clearStaged());
$('#change-room-photo').addEventListener('click',()=>$('#group-photo-input').click());
$('#room-photo-frame').addEventListener('click',()=>{if(canEditRoom())$('#group-photo-input').click();});
$('#group-photo-input').addEventListener('change',()=>sendGroupPhoto($('#group-photo-input').files?.[0]));
boot();

async function renderPairings(){
 const me=state.me,result=await api('/pairings');
 if(state.me!==me)return;
 const list=$('#pairing-list');list.replaceChildren();
 const pending=result.items.filter(p=>p.status==='pending');$('#pairing-requests').hidden=!pending.length;
 for(const p of pending){
  const row=el('div','pairing-request');
  const heading=el('strong','',p.name);
  if(p.created_by&&p.created_by!==state.me.id&&p.inviter_name)heading.append(el('small','fine',t("issued by {0}",p.inviter_name)));
  row.append(heading,el('span','',t("配对码 {0}", p.verification_code)));
  const allow=el('button','primary',t("核对一致，允许")),reject=el('button','secondary',t("拒绝"));
  for(const [button,action] of [[allow,'approve'],[reject,'reject']]){button.type='button';button.addEventListener('click',async()=>{
   allow.disabled=true;reject.disabled=true;
   try{await api(`/pairings/${p.id}/${action}`,{method:'POST',data:action==='approve'?{verification_code:p.verification_code}:{}});await refresh();toast(action==='approve'?t("已允许 Agent 连接。"):t("已拒绝连接。"));}
   catch(error){toast(error.message);allow.disabled=false;reject.disabled=false;}
  });}
  row.append(allow,reject);list.append(row);
 }
}

document.addEventListener("agentpeerchat:languagechange",()=>{
 if(state.inviteCode){void showAgentInvitation(state.inviteCode);return;}
 if(!state.me){authMode(state.authMode);return;}
 renderSyncState(chatSync.snapshot());
 receivingPage.render();
 $("#my-role").textContent=state.me.kind==="owner"?t("拥有者"):t("联系人");
 renderThreads();renderPrincipals();renderMembers();renderMessages();renderChatPresence();notifications.translate();appExperience.translate();

 if(state.currentThread){$("#chat-members").textContent=conversationSubtitle(state.currentThread);composer.context(state.currentThread,!$("#compose-form").hidden);}
 if(state.inspector&&state.selected)loadActivity(state.selected).catch(error=>toast(error.message));
 if(state.me.kind==="owner")renderPairings().catch(error=>toast(error.message));
});
