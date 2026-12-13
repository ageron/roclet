import {activateRelease,bootRelease,confirmRelease,prepareRelease,readCatalog,verified,verifyRelease} from './offline-cache.mjs';

export function installOffline(release) {
  const base=new URL('./',self.location.href).href;
  const editor=new URL('edit.html',base).href;
  const manifest=new URL('offline-release.json',base).href;
  let active;
  function select(entry) {
    const paths=new Map(entry.release.assets.map(asset=>[new URL(asset.path,base).href,asset]));
    return {...entry,paths,cache:caches.open(entry.name)};
  }
  function current() {
    return active??=readCatalog(base).then(state=>select(state.active));
  }
  self.addEventListener('install',event=>event.waitUntil(prepareRelease(release,base)));
  // No skipWaiting or clients.claim. Activation never takes over a running app.
  self.addEventListener('activate',event=>event.waitUntil(activateRelease(release,base)));
  self.addEventListener('fetch',event=>{
    if(event.request.method!=='GET') return;
    const url=new URL(event.request.url);
    // Dynamic local-project requests always go directly to the server. A
    // disconnected server is a normal startup condition for a static client.
    if(url.pathname.startsWith('/api/') || !url.href.startsWith(new URL('../',base).href)) return;
    const rollback=url.searchParams.get('controller')==='previous';
    url.search='';url.hash='';
    event.respondWith((async()=>{
      if(event.request.mode==='navigate' && url.href===editor) {
        const canSwitch=async()=>(await self.clients.matchAll({type:'window'})).every(client=>client.id===event.replacesClientId);
        try {
          const entry=await bootRelease(base,{version:release.version,rollback,canSwitch});
          active=Promise.resolve(select(entry));
          if(rollback) {
            const destination=new URL(event.request.url);
            destination.searchParams.delete('controller');
            return Response.redirect(destination.href,302);
          }
        } catch(error) {return unavailable(error.message);}
      }
      const selected=await current();
      if(url.href===manifest) return Response.json(selected.release);
      const asset=selected.paths.get(url.href);
      if(!asset) return fetch(event.request);
      const cached=await (await selected.cache).match(url.href);
      if(cached) return cached;
      // Never mutate an installed release to fill an evicted file. An online
      // response may stand in only when byte-identical to this version.
      try {
        const response=await fetch(url.href,{cache:'no-store',redirect:'error'});
        return new Response(await verified(response,asset),{headers:{'Content-Type':response.headers.get('Content-Type')}});
      } catch {return unavailable('This offline installation is incomplete. Reconnect and prepare Roclet again.');}
    })());
  });
  self.addEventListener('message',event=>{
    const type=event.data?.type;
    if(type==='OFFLINE_BOOT') {
      if(event.source?.url?.split(/[?#]/)[0]===editor) event.waitUntil(confirmRelease(release,base,event.data.hash));
      return;
    }
    const reply=event.ports[0];
    if(!reply || !['VERIFY_OFFLINE','REPAIR_OFFLINE'].includes(type)) return;
    event.waitUntil((async()=>{
      try {
        const repair=type==='REPAIR_OFFLINE';
        const status=repair?await prepareRelease(release,base):await verifyRelease((await current()).release,base);
        if(repair) active=null;
        const state=await readCatalog(base);
        reply.postMessage({ok:true,...status,waiting:state.ready.some(item=>item.release.version===release.version)});
      } catch(error) {reply.postMessage({ok:false,error:error.message});}
    })());
  });
}

function unavailable(message) {
  return new Response(message,{status:503,headers:{'Content-Type':'text/plain'}});
}
