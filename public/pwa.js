import {t} from './i18n.js';
export function createAppExperience({installButton,settingsButton,banner,showHelp,onPush,onResume}){
 let deferred,registration;const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
 // iOS keeps the layout viewport full height under the keyboard and pans the
 // visual viewport instead. Pin the app to the visible area (top + height) and
 // flag the open keyboard so the bottom tab bar can step aside. Once it closes,
 // undo any page scroll iOS left behind so the chat drops back into place.
 const viewport=()=>{const view=window.visualViewport,height=view?.height||innerHeight,top=view?.offsetTop||0,root=document.documentElement;root.style.setProperty('--app-height',`${height}px`);root.style.setProperty('--viewport-top',`${top}px`);const field=document.activeElement,typing=!!field&&(field.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(field.tagName));const open=innerHeight-height>120;root.classList.toggle('keyboard-open',typing&&open);if(!open&&(scrollY||document.scrollingElement?.scrollTop))scrollTo(0,0);};
 const connectivity=()=>{banner.hidden=navigator.onLine!==false;banner.textContent=t('You’re offline. Your draft is saved; reconnect to send.');document.body.classList.toggle('app-offline',navigator.onLine===false);};
 const translate=()=>{installButton.title=installButton.ariaLabel=t('Install app');settingsButton.textContent=t(standalone()?'App installed':'Install app');connectivity();};
 window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;installButton.hidden=standalone();});window.addEventListener('appinstalled',()=>{deferred=null;installButton.hidden=true;translate();});
 const install=async()=>{if(standalone()){showHelp(t('App installed'),t('You’re already using the app.'));return;}if(deferred){const event=deferred;deferred=null;await event.prompt();await event.userChoice;installButton.hidden=true;}else showHelp(t('Install app'),t(/iPhone|iPad|iPod/.test(navigator.userAgent)?'Open this site in Safari, tap Share, then Add to Home Screen.':'In Chrome, open the ⋮ menu and choose Install app or Add to Home screen.'));};
 installButton.addEventListener('click',()=>void install());settingsButton.addEventListener('click',()=>void install());window.addEventListener('online',()=>{connectivity();void onResume();});window.addEventListener('offline',connectivity);window.addEventListener('pageshow',()=>{viewport();if(navigator.onLine!==false)void onResume();});window.addEventListener('resize',viewport);window.visualViewport?.addEventListener('resize',viewport);window.visualViewport?.addEventListener('scroll',viewport);document.addEventListener('focusout',()=>setTimeout(viewport,350));
 navigator.serviceWorker?.addEventListener('message',event=>{if(event.data?.type==='mailbox_changed')void onPush();});
 // A deploy installs a new shell that waits while the app is on screen. Show a
 // one-tap banner; tapping it (or leaving the app) activates the new shell and
 // reloads once. Drafts are already stored; the open chat and reading position
 // are saved here and restored after the reload.
 const RESUME='agentpeerchat.resume';
 const saveSpot=()=>{try{const list=document.getElementById('message-list'),box=list?.getBoundingClientRect(),atBottom=!list||list.scrollHeight-list.scrollTop-list.clientHeight<40;let anchor=null,offset=0;if(list&&!atBottom)for(const item of list.querySelectorAll('[data-message-id]')){const top=item.getBoundingClientRect().top-box.top;if(top>=-4){anchor=item.dataset.messageId;offset=top;break;}}sessionStorage.setItem(RESUME,JSON.stringify({hash:location.hash,anchor,offset,at:Date.now()}));}catch{}};
 const restoreSpot=()=>{let spot;try{spot=JSON.parse(sessionStorage.getItem(RESUME)||'null');sessionStorage.removeItem(RESUME);}catch{}if(!spot||Date.now()-spot.at>60000||!spot.anchor||spot.hash!==location.hash)return;let tries=0;const timer=setInterval(()=>{const list=document.getElementById('message-list'),item=list&&[...list.querySelectorAll('[data-message-id]')].find(node=>node.dataset.messageId===spot.anchor);if(item){clearInterval(timer);setTimeout(()=>{list.scrollTop+=item.getBoundingClientRect().top-list.getBoundingClientRect().top-spot.offset;},120);}else if(++tries>40)clearInterval(timer);},150);};
 let updateBanner=null,pending=null;const showUpdate=worker=>{if(!updateBanner){updateBanner=document.createElement('button');updateBanner.type='button';updateBanner.id='update-banner';updateBanner.className='update-banner';updateBanner.addEventListener('click',()=>{updateBanner.disabled=true;updateBanner.textContent='새 버전 적용 중…';saveSpot();pending?.postMessage({type:'skip-waiting'});});document.body.append(updateBanner);}updateBanner.textContent='새 버전이 나왔어요 · 눌러서 적용';updateBanner.hidden=false;pending=worker;};
 const watch=reg=>{if(!reg)return reg;const offer=()=>{if(reg.waiting&&navigator.serviceWorker.controller)showUpdate(reg.waiting);};offer();reg.addEventListener('updatefound',()=>{const worker=reg.installing;worker?.addEventListener('statechange',()=>{if(worker.state==='installed')offer();});});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void reg.update().catch(()=>{});else if(reg.waiting&&navigator.serviceWorker.controller){saveSpot();reg.waiting.postMessage({type:'skip-waiting'});}});
  setInterval(()=>{if(document.visibilityState==='visible')void reg.update().catch(()=>{});},30*60*1000);return reg;};
 if(navigator.serviceWorker?.controller){let reloaded=false;navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!reloaded){reloaded=true;saveSpot();location.reload();}});}
 if('serviceWorker'in navigator&&isSecureContext){registration=navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).then(watch).catch(()=>null);}
 restoreSpot();
 viewport();translate();return {ready:()=>registration||Promise.resolve(null),translate};
}
export function createPushClient({api,experience,language=()=> 'en',storage=globalThis.localStorage,onMode=()=>{}}){
 let active=false,registered=false,applied=null;const MODE_KEY='agentpeerchat.pushMode';
 const mode=()=>{try{return storage?.getItem(MODE_KEY)==='decisions'?'decisions':'all';}catch{return 'all';}};
 async function subscribe(){const registration=await experience.ready();if(!registration?.pushManager)return false;await navigator.serviceWorker.ready;
  const {public_key}=await api('/push/key');const key=Uint8Array.from(atob(public_key.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  let subscription=await registration.pushManager.getSubscription();if(subscription&&subscription.options.applicationServerKey&&Array.from(new Uint8Array(subscription.options.applicationServerKey)).join()!==Array.from(key).join()){await subscription.unsubscribe();subscription=null;}
  subscription??=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  const result=await api('/push/subscriptions',{method:'POST',data:{...subscription.toJSON(),language:language(),mode:mode()}});registered=true;applied=result?.mode==='decisions'?'decisions':'all';try{onMode(applied,mode());}catch{}return true;
 }
 return {async enable(){active=true;if(!('Notification'in globalThis)||!('PushManager'in globalThis))return false;return subscribe();},async restore(){active=true;if(globalThis.Notification?.permission==='granted')try{return await subscribe();}catch{}return false;},enabled:()=>active&&registered,mode,
 // Plan default: the owner's phone rings only for decision requests until they choose otherwise.
 defaultMode(fallback){try{if(storage&&storage.getItem(MODE_KEY)===null)storage.setItem(MODE_KEY,fallback==='decisions'?'decisions':'all');}catch{}},
 // Phone notifications for every message, or only for decision requests.
 // Returns {ok,mode}: ok is false when the server did not store the requested mode.
 async setMode(next){const want=next==='decisions'?'decisions':'all',before=mode();try{storage?.setItem(MODE_KEY,want);}catch{}
  // The device keeps two values apart: what the person chose (storage) and what the server
  // last applied. mode in the result is always what the checkbox should show.
  if(!registered)return {ok:true,mode:want,pending:true};
  // A failed save changes nothing: the earlier choice stays and the box shows the last value
  // the server applied (subscribe only updates applied after the server answers).
  try{await subscribe();}catch(error){try{storage?.setItem(MODE_KEY,before);}catch{}return {ok:false,mode:applied??before,error};}
  // A server without push_mode applies all; the choice is kept so a later restore re-sends it
  // and the box follows once the server is upgraded.
  if(applied!==want)return {ok:false,mode:applied};
  return {ok:true,mode:want};},
 applied:()=>applied,
 async stop(){active=false;registered=false;try{const registration=await experience.ready(),subscription=await registration?.pushManager?.getSubscription();if(subscription){await api('/push/subscriptions',{method:'DELETE',data:{endpoint:subscription.endpoint}});await subscription.unsubscribe();}}catch{}}};
}
