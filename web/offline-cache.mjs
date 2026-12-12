// One atomic Cache.put publishes the catalog for a deployment. No release
// cache is modified in place. A waiting worker may prepare its own release,
// but only activation (after old clients close) changes the running version.
export const sha256 = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
const scope = base => encodeURIComponent(new URL(base).pathname);
const prefix = base => `roclet-release-${scope(base)}-`;
export const cacheName = (release,base) => prefix(base)+release.version;
const marker = base => new URL('offline-complete',base).href;
const index = base => new URL('offline-catalog',base).href;
const catalogName = base => 'roclet-offline-'+scope(base);
const locked = (base,operation) => navigator.locks.request(catalogName(base),operation);
const write = async (storage,base,state) => (await storage.open(catalogName(base))).put(index(base),Response.json(state));

export async function readCatalog(base,storage=caches) {
  const saved=await (await storage.open(catalogName(base))).match(index(base));
  return saved ? saved.json() : {ready:[]};
}

export async function verified(response,asset) {
  if(!response?.ok) throw new Error(`Missing offline asset: ${asset.path}`);
  const bytes=await response.arrayBuffer();
  if(bytes.byteLength!==asset.bytes || await sha256(bytes)!==asset.sha256) throw new Error(`Integrity check failed: ${asset.path}`);
  return bytes;
}

// The ordered JSON encoding matches tools/package.zig and sharing.mjs.
async function validate(release,base) {
  const paths=new Set([marker(base),index(base),new URL('offline-release.json',base).href,new URL('offline-worker.mjs',base).href]);
  if(release.schema!==1 || !Array.isArray(release.assets) || !release.assets.length ||
     await sha256(new TextEncoder().encode(JSON.stringify(release.assets)))!==release.version) throw Error('Invalid offline manifest.');
  for(const asset of release.assets) {
    const {path,bytes,sha256:digest}=asset;
    const url=new URL(path,base).href;
    if(typeof path!=='string' || !/^(?:\.\.\/)?[\w.-]+(?:\/[\w.-]+)*$/.test(path) ||
       path.replace(/^\.\.\//,'').split('/').some(segment=>segment==='.' || segment==='..') ||
       !Number.isSafeInteger(bytes) || bytes<0 || !/^[a-f0-9]{64}$/.test(digest) || paths.has(url)) throw Error('Invalid offline asset: '+path);
    paths.add(url);
  }
}

async function check({release,name},base,storage) {
  const cache=await storage.open(name);
  if(await (await cache.match(marker(base)))?.text()!==release.version) throw Error('Offline installation is incomplete. Prepare it again while online.');
  for(const asset of release.assets) await verified(await cache.match(new URL(asset.path,base).href),asset);
  return {version:release.version,files:release.assets.length,bytes:release.assets.reduce((n,a)=>n+a.bytes,0)};
}

function find(state,release,base) {
  return [state.active,state.previous,...state.ready].find(entry=>entry?.release.version===release.version) ??
    {release,name:cacheName(release,base)};
}

export async function verifyRelease(release,base,{storage=caches}={}) {
  await validate(release,base);
  const entry=find(await readCatalog(base,storage),release,base);
  if(!await storage.has(entry.name)) throw Error('Offline installation is missing.');
  return check({release,name:entry.name},base,storage);
}

export async function prepareRelease(release,base,{storage=caches,fetcher=fetch,progress=()=>{}}={}) {
  await validate(release,base);
  return locked(base,async()=>{
    const state=await readCatalog(base,storage);
    const existing=find(state,release,base);
    let source;
    if(await storage.has(existing.name)) {
      try {return await check(existing,base,storage);}
      catch {source=await storage.open(existing.name);}
    }
    const name=cacheName(release,base)+'-'+crypto.randomUUID();
    const staged=await storage.open(name);
    let publishing=false;
    try {
      let done=0;
      for(const asset of release.assets) {
        const url=new URL(asset.path,base).href;
        let response=await source?.match(url),bytes;
        if(response) {
          try {bytes=await verified(response,asset);} catch { /* fetch this member */ }
        }
        if(!bytes) {
          response=await fetcher(url,{cache:'no-store',credentials:'same-origin',redirect:'error'});
          bytes=await verified(response,asset);
        }
        await staged.put(url,new Response(bytes,{headers:{'Content-Type':response.headers.get('Content-Type')??'application/octet-stream'}}));
        progress(++done,release.assets.length);
      }
      await staged.put(marker(base),new Response(release.version));
      const entry={release,name};
      const status=await check(entry,base,storage);
      // Repairing the same content is safe even for a live client.
      if(existing===state.active) state.active=entry;
      else if(existing===state.previous) state.previous=entry;
      else state.ready=state.ready.filter(item=>item!==existing).concat(entry);
      publishing=true;
      await write(storage,base,state);
      return status;
    } catch(error) {
      // A worker may lose the catalog write's acknowledgement. Reconcile
      // before deleting anything. An unreadable catalog leaves the stage
      // intact for cleanup by the next successful boot.
      if(publishing) {
        const saved=await readCatalog(base,storage);
        if(find(saved,release,base).name===name) return check({release,name},base,storage);
      }
      await storage.delete(name);
      throw error;
    }
  });
}
export const repairRelease=prepareRelease;

// v1 of the worker stored only the hash of the ordered assets. Reconstruct
// its manifest from insertion order and verify the hash before offering it.
async function legacyRelease(base,storage) {
  for(const name of await storage.keys()) {
    if(!name.startsWith(prefix(base))) continue;
    const cache=await storage.open(name),version=await (await cache.match(marker(base)))?.text();
    if(!version || name!==prefix(base)+version) continue;
    const assets=[];
    for(const {url} of await cache.keys()) {
      if(url===marker(base)) continue;
      const path=url.startsWith(base)?url.slice(base.length):'../'+url.slice(new URL('../',base).href.length);
      const bytes=await (await cache.match(url)).arrayBuffer();
      assets.push({path,bytes:bytes.byteLength,sha256:await sha256(bytes)});
    }
    const release={schema:1,version,assets};
    try {await validate(release,base);return {name,release};} catch { /* incomplete */ }
  }
}

export function activateRelease(release,base,storage=caches) {
  return locked(base,async()=>{
    const state=await readCatalog(base,storage);
    const entry=find(state,release,base);
    await validate(release,base);
    await check(entry,base,storage);
    if(state.active?.release.version===release.version) return state.active;
    state.previous=state.previous ?? state.active ?? await legacyRelease(base,storage);
    if(state.previous?.release.version===release.version) delete state.previous;
    state.active=entry;
    state.ready=state.ready.filter(item=>item!==entry);
    await write(storage,base,state);
    return entry;
  });
}

// Never combine a previous compiler with a current editor. Roll back only
// between clients, before responding to the first navigation of a new boot.
export function bootRelease(base,{version,rollback=false,canSwitch,storage=caches}) {
  return locked(base,async()=>{
    const state=await readCatalog(base,storage);
    if(!rollback) {
      // Preparing again after a rollback may reuse the same installed SW.
      // In that case there is no new 'activate' event. Select the explicitly
      // restaged candidate only on a navigation after the last client closes.
      const retry=state.ready.find(entry=>entry.release.version===version);
      if(retry && await canSwitch()) {
        try {
          await check(retry,base,storage);
          await write(storage,base,{
            active:retry,previous:state.previous??state.active,
            ready:state.ready.filter(entry=>entry!==retry),
          });
          return retry;
        } catch(error) {if(!state.active) throw error;}
      }
      if(!state.active) throw Error('Offline installation is missing.');
      if(!state.previous) return state.active;
      try {await check(state.active,base,storage);return state.active;} catch { /* try previous */ }
    }
    if(!state.previous || !await canSwitch()) throw Error('Close other Roclet tabs and retry with a verified previous release.');
    await check(state.previous,base,storage);
    state.active=state.previous;
    delete state.previous;
    await write(storage,base,state);
    return state.active;
  });
}

export function confirmRelease(release,base,hash,storage=caches) {
  return locked(base,async()=>{
    const state=await readCatalog(base,storage);
    if(!state.active || state.active.release.version!==release.version || !hash ||
       release.assets.find(a=>a.path==='../artifacts/roclet.wasm')?.sha256!==hash) return false;
    if(state.confirmed===state.active.name) return true;
    await check(state.active,base,storage);
    state.confirmed=state.active.name;
    delete state.previous;
    await write(storage,base,state);
    // Leave staged updates and stores for other deployments alone.
    const keep=new Set([state.active.name,...state.ready.map(item=>item.name)]);
    for(const name of await storage.keys()) if(name.startsWith(prefix(base)) && !keep.has(name)) await storage.delete(name);
    return true;
  });
}
