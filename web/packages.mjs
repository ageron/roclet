import {decodeCacheStream,encodeCacheStream} from './build-cache.mjs';
const encoder=new TextEncoder();
// Workers must install onmessage synchronously. Load the Roc decisions only
// once a notebook needs a package, before doing any cache or network work.
let rules;
function policy() {
  return rules??=import('./roc.mjs').then(({session})=>({
    fits:bytes=>session(24,Math.min(bytes,0xffffffff)),
    lookup:(refresh,cached,reloaded)=>session(30,refresh,cached,reloaded),
    canBypassLock:(entered,aborted)=>session(31,entered,aborted),
    report:elapsed=>session(32,elapsed),
  }));
}
const packageKey=async url=>'/cache/package/'+[...new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(url)))].map(b=>b.toString(16).padStart(2,'0')).join('');
// Only failures to acquire a usable archive can be resolved by a chooser.
// Exceptions from the compiler itself must escape and retire its worker.
class BundleError extends Error {}
class RejectedBundle extends BundleError {}

// URLs and extraction destinations come exclusively from Roc's resolver. The
// compiler verifies Roc package hashes and unbundles archives; JS stores bytes.
export class BrowserPackages {
  constructor(cache,{fetch=globalThis.fetch.bind(globalThis),loadBundle,onDownload=()=>{},onProgress=()=>{},locks=globalThis.navigator?.locks,downloadTimeout=45000}={}) {this.cache=cache;this.fetch=fetch;this.loadBundle=loadBundle;this.onDownload=onDownload;this.onProgress=onProgress;this.locks=locks;this.downloadTimeout=downloadTimeout;this.loaded=null;}
  async remember(transport,url,bytes) {
    const {fits}=await policy();
    if(!fits(bytes.length)) throw new BundleError('Roc package exceeds the 32 MiB browser cache limit');
    if(!transport.installPackage(url,bytes)) throw new RejectedBundle('Roc could not install this bundle. It may have an invalid archive or content hash. Choose the bundle from the download link.');
    const snapshot=await this.loaded,{entries}=snapshot,path=await packageKey(url);
    snapshot.total+=bytes.length-(entries.get(path)?.length??0);
    entries.set(path,bytes);
    for(const [key,value] of entries) {
      if(fits(snapshot.total)) break;
      entries.delete(key);snapshot.total-=value.length;
    }
    try {await this.cache.save(encodeCacheStream([{path,bytes}]));} catch { /* Verified package remains mounted if storage is unavailable. */ }
  }
  load() {
    return this.loaded=this.cache.load().then(decodeCacheStream).then(records=>{
      const entries=new Map(records.map(({path,bytes})=>[path,bytes]));
      let total=0;
      for(const bytes of entries.values()) total+=bytes.length;
      return {entries,total};
    });
  }
  async restore(transport,url,path,refresh=false) {
    const {lookup}=await policy();
    let snapshot=await this.loaded;
    let action=lookup(refresh,snapshot?.entries.has(path),false);
    if(action===0) {
      snapshot=await this.load();
      action=lookup(refresh,snapshot.entries.has(path),true);
    }
    if(action===2)return false;
    const cached=snapshot.entries.get(path);
    if(transport.installPackage(url,cached))return true;
    snapshot.entries.delete(path);
    snapshot.total-=cached.length;
    await this.cache.remove(path);
    // The adapter's zero result can also mean a partial mount. Do not
    // download or try to install another copy into this instance.
    throw new Error('Cannot restore cached Roc package. Run again to reload it.');
  }
  async read(response,url,signal) {
    const {fits,report}=await policy();
    const total=Number(response.headers.get('content-length'))||undefined;
    if(total && !fits(total)){await response.body?.cancel();throw new Error('Roc package exceeds the 32 MiB browser cache limit');}
    if(!response.body)return new Uint8Array(await response.arrayBuffer());
    const reader=response.body.getReader(),chunks=[];let received=0,lastReport=0;
    try {
      for(;;) {
        signal.throwIfAborted();
        const {done,value}=await reader.read();if(done)break;
        received+=value.length;
        if(!fits(received))throw new Error('Roc package exceeds the 32 MiB browser cache limit');
        chunks.push(value);
        const now=performance.now();
        if(report(now-lastReport)){this.onProgress({phase:'downloading',url,received,total});lastReport=now;}
      }
      this.onProgress({phase:'downloading',url,received,total});
      const bytes=new Uint8Array(received);let offset=0;
      for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      return bytes;
    } catch(error) {await reader.cancel().catch(()=>{});throw error;}
    finally {reader.releaseLock();}
  }
  async install(transport,url,resumed) {
    // A user-selected archive may arrive after slot eviction. Only the same
    // compiler-resolved URL can consume it. Check the content hash before
    // caching, and do not issue another automatic download.
    if (resumed) {
      await this.load();
      try { await this.remember(transport,url,resumed.bytes); return 'loaded'; }
      catch (error) { return this.prompt(transport,url,error,true); }
    }
    const path=await packageKey(url);
    if(await this.restore(transport,url,path))return 'cached';
    let failure;
    this.onDownload(true);
    try {
      const signal=AbortSignal.timeout(this.downloadTimeout);
      const download=async(recheck=false)=>{
        if(recheck && await this.restore(transport,url,path,true))return 'cached';
        let bytes;
        try {
          signal.throwIfAborted();
          this.onProgress({phase:'downloading',url});
          const response=await this.fetch(url,{mode:'cors',credentials:'omit',signal,onProgress:this.onProgress});
          if(!response.ok)throw new Error(`HTTP ${response.status}`);
          bytes=await this.read(response,url,signal);
        } catch(error) { throw new BundleError(error.message,{cause:error}); }
        this.onProgress({phase:'verifying',url});
        await this.remember(transport,url,bytes);
        return 'downloaded';
      };
      if(this.locks) {
        let entered=false;
        try {
          const name=`roclet:${this.cache.namespace??'packages'}:${path}`;
          const immediate=await this.locks.request(name,{ifAvailable:true},lock=>{if(!lock)return null;entered=true;return download(true);});
          if(immediate!==null)return immediate;
          this.onProgress({phase:'waiting',url});
          return await this.locks.request(name,{signal},()=>{entered=true;return download(true);});
        } catch(error) {
          // Restricted contexts may expose an unusable LockManager. Retain the
          // ordinary verified download path, without retrying a failed owner.
          if(!entered && signal.aborted)throw new BundleError(error.message,{cause:error});
          if(!(await policy()).canBypassLock(entered,signal.aborted))throw error;
        }
      }
      return await download();
    } catch(error) {failure=error;}
    finally {this.onDownload(false);}
    return this.prompt(transport,url,failure,false);
  }
  async prompt(transport,url,failure,retry) {
    if(!(failure instanceof BundleError))throw failure;
    if(!this.loadBundle) throw new Error(`Cannot download Roc package ${url}: ${failure.message}`);
    for(;;) {
      const bytes=await this.loadBundle({url,error:failure.message,retry,discard:failure instanceof RejectedBundle});
      try {await this.remember(transport,url,bytes);return 'loaded';}
      catch(error) {
        if(!(error instanceof BundleError))throw error;
        failure=error;retry=true;
      }
    }
  }
  async evaluate(transport,request,resumed) {
    const installed=new Set();
    for(;;) {
      const result=await transport(request),required=result.packagesRequired;
      if (!required?.length) {
        if (resumed) throw new Error('Unexpected package continuation');
        return result;
      }
      for(const url of new Set(required.map(packageRequest=>packageRequest.url))) {
        if(typeof url!=='string' || installed.has(url)) throw new Error(`Compiler could not resolve installed package: ${url}`);
        if (resumed && url !== resumed.url) {
          if (!await this.restore(transport,url,await packageKey(url)))
            throw new Error('Missing verified dependency during package recovery');
        } else {
          await this.install(transport,url,resumed);
          resumed = null;
        }
        installed.add(url);
      }
    }
  }
}
