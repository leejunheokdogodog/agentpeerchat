/* Static app shell only. Never cache APIs, messages, credentials or invitation URLs. Shell id is in pwa-assets.js. */
importScripts('/pwa-assets.js');
// A new release waits while the app is on screen so the page can offer a
// one-tap "new version" banner instead of reloading under the user's fingers.
// With no visible window (app closed or in the background) it applies at once.
self.addEventListener('install',event=>event.waitUntil((async()=>{const cache=await caches.open(PWA_CACHE);await cache.addAll(PWA_ASSETS);const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});if(!windows.some(client=>client.visibilityState==='visible'))await self.skipWaiting();})()));
self.addEventListener('message',event=>{if(event.data?.type==='skip-waiting')void self.skipWaiting();});
self.addEventListener('activate',event=>event.waitUntil((async()=>{await Promise.all((await caches.keys()).filter(k=>k.startsWith('agentpeerchat-shell-')&&k!==PWA_CACHE).map(k=>caches.delete(k)));await self.clients.claim();})()));
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);if(request.method!=='GET'||url.origin!==self.location.origin||url.pathname.startsWith('/api/')||url.search)return;
 if(request.mode==='navigate'){event.respondWith((async()=>{try{return await fetch(request,{cache:'no-store',signal:AbortSignal.timeout(4000)});}catch(error){const cache=await caches.open(PWA_CACHE);return cache.match(error.name==='TimeoutError'||error.name==='AbortError'?'/index.html':'/offline.html');}})());return;}
 if(PWA_ASSETS.includes(url.pathname))event.respondWith((async()=>{const cache=await caches.open(PWA_CACHE);return(await cache.match(url.pathname))||fetch(request);})());
});
self.addEventListener('push',event=>event.waitUntil((async()=>{
 let data={};try{data=event.data?.json()||{};}catch{}const thread=typeof data.thread_id==='string'&&/^thr_[A-Za-z0-9_-]+$/.test(data.thread_id)?data.thread_id:null;
 const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});for(const client of clients)client.postMessage({type:'mailbox_changed'});
 if(clients.some(client=>client.focused&&client.visibilityState==='visible'&&thread&&new URLSearchParams(new URL(client.url).hash.slice(1)).get('thread')===thread))return;
 const zh=data.language==='zh';const title=typeof data.title==='string'&&data.title?data.title.slice(0,80):'AgentPeerChat',body=typeof data.body==='string'&&data.body?data.body.slice(0,200):(zh?'有新消息，点按查看对话。':'New message. Tap to open the conversation.');await self.registration.showNotification(title,{body,tag:thread||'agentpeerchat',icon:'/icon-192.png',badge:'/icon-192.png',data:{url:thread?'/#thread='+encodeURIComponent(thread):'/'}});
})()));
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil((async()=>{const target=new URL(event.notification.data?.url||'/',self.location.origin);if(target.origin!==self.location.origin)return;const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});const client=clients.find(c=>new URL(c.url).origin===target.origin);if(client){await client.navigate(target.href);await client.focus();}else await self.clients.openWindow(target.href);})());});
