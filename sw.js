'use strict';
// The build injects an allowlist of public app resources. User media and scores
// are never put in Cache Storage, intercepted, or sent to any endpoint.
const entries = [["./", 24215], ["app.css", 33573], ["app.js", 93921], ["audio.js", 12741], ["capture.js", 960], ["face.js", 5468], ["icon256.png", 15086], ["icon512.png", 32183], ["install.css", 1484], ["install.js", 4724], ["LICENSE-MediaPipe.txt", 12331], ["NOTICE-MediaPipe.txt", 1437], ["mediapipe-local.js", 8650933], ["manifest.webmanifest", 435], ["mark.svg", 257], ["mesh.svg", 40313], ["tablet.css", 8234], ["touch.js", 2187], ["LICENSE-whisper-cpp.txt", 1078], ["LICENSE-whisper-model.txt", 1063], ["LICENSE-whisper-node.txt", 1194], ["NOTICE.txt", 767], ["client.js", 2948], ["model-0.bin", 7602176], ["model-1.bin", 7602176], ["model-2.bin", 7602176], ["model-3.bin", 7602176], ["model-4.bin", 7602176], ["model-5.bin", 7602176], ["model-6.bin", 7602176], ["model-7.bin", 6492393], ["whisper-node.js", 128967], ["whisper-node.wasm", 4732910], ["worker.js", 2572]];
const version = '81f6d131030545';
const scope = self.registration.scope;
const prefix = 'shengji-ipad:' + new URL(scope).pathname + ':';
const current = prefix + version;
const paths = new Map(entries.map(([p,n]) => [new URL(p,scope).href,n]));
const total = entries.reduce((v,[,n])=>v+n,0);
const page = new URL('index.html',scope).href;
function keyFor(url){
  const key = new URL(url);
  key.search = ''; key.hash = '';
  return key.href===page ? scope : key.href;
}
async function report(state,bytes=0) {
  const pages = await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for (const client of pages) {
    if(client.url.startsWith(scope)) client.postMessage({app:'shengji',version,state,bytes,total});
  }
}
async function download(key,cache) {
  const response = await fetch(key,{cache:'no-store',credentials:'same-origin',redirect:'follow'});
  if (!response.ok || new URL(response.url).origin!==self.location.origin)
    throw new Error('Resource unavailable');
  const type = response.headers.get('Content-Type')||'';
  if (key!==scope && (/text\/html/i.test(type) || response.redirected)) throw new Error('Unexpected login');
  if (key.endsWith('.js') && !/javascript|ecmascript/i.test(type)) throw new Error('Cannot run script');
  if(key===scope){
    const html = await response.text();
    if(!html.includes('id="matchStart"')||!html.includes('id="offlineButton"')) throw new Error('Invalid entry');
    const headers = new Headers(response.headers);
    for(const h of ['content-length','content-encoding','vary','set-cookie']) headers.delete(h);
    headers.set('content-type','text/html;charset=utf-8');
    await cache.put(key,new Response(html,{headers}));
  }else{
    // Size check for models also catches login HTML disguised as binary files.
    if(/\.(bin|wasm)$/.test(key) && (await response.clone().arrayBuffer()).byteLength!==paths.get(key))
      throw new Error('Incomplete model');
    const headers = new Headers(response.headers);
    for(const h of ['content-length','content-encoding','vary','set-cookie']) headers.delete(h);
    await cache.put(key,new Response(response.body,{headers}));
  }
}
let pending;
async function fill(){
  const cache=await caches.open(current);
  const saved=new Set((await cache.keys()).map(r=>r.url));
  let n=0;
  const todo=[];
  for(const [key,size] of paths){
    if(saved.has(key)) n+=size;
    else todo.push(key);
  }
  if(todo.length) await report('saving',n);
  async function part(){
    while(todo.length){
      const key=todo.shift();
      try { await download(key,cache); }
      catch(error){todo.length=0;throw error;}
      n+=paths.get(key);
      await report('saving',n);
    }
  }
  const results=await Promise.allSettled([part(),part()]);
  const failed=results.find(r=>r.status==='rejected');
  if(failed) {
    await report(failed.reason?.name==='QuotaExceededError'?'space':'failed',n);
    throw failed.reason;
  }
}
function ensure(){
  if(!pending) pending=fill().finally(()=>{pending=null});
  return pending;
}
self.addEventListener('install',event=>{
  event.waitUntil(ensure().then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    await self.clients.claim();
    for(const name of await caches.keys()) if(name.startsWith(prefix) && name!==current) await caches.delete(name);
    await report('ready',total);
  })());
});
self.addEventListener('message',event=>{
  if(event.data?.app==='shengji' && event.data.action==='check'){
    event.waitUntil(ensure().then(()=>report('ready',total)).catch(()=>{}));
  }
});
self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET' || request.headers.has('Range'))return;
  const key=keyFor(request.url);
  if(!paths.has(key))return;
  event.respondWith((async()=>{
    const cache=await caches.open(current);
    const stored=await cache.match(key);
    if(stored)return stored;
    await download(key,cache);
    return cache.match(key);
  })());
});
