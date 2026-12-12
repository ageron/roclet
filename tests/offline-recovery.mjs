import {assert} from './harness.mjs';
import {
  activateRelease,bootRelease,cacheName,confirmRelease,prepareRelease,readCatalog,
  repairRelease,sha256,verifyRelease,
} from '../web/offline-cache.mjs';

const encode=text=>new TextEncoder().encode(text);
async function release(source) {
  const assets=[];
  for(const [path,text] of [['edit.html',source],['../artifacts/roclet.wasm','compiler']]) {
    assets.push({path,bytes:encode(text).length,sha256:await sha256(encode(text))});
  }
  return {schema:1,version:await sha256(encode(JSON.stringify(assets))),assets};
}

// Interrupt writes to Cache Storage itself, including the completion marker
// and atomic publication. All other operations still use the real browser.
function interruptAt(write,after=false) {
  return {
    has:name=>caches.has(name),delete:name=>caches.delete(name),
    async open(name) {
      const cache=await caches.open(name);
      return {match:url=>cache.match(url), put:async(url,body)=>{
        if(--write===0 && !after) throw new DOMException('No space','QuotaExceededError');
        await cache.put(url,body);
        if(write===0 && after) throw Error('Lost catalog receipt');
      }};
    },
  };
}

export async function offlineRecovery(report) {
  const id=crypto.randomUUID(),base=new URL('./'+id+'/web/',location.href).href;
  const previous=await release('previous'),candidate=await release('candidate');
  const editor=new URL('edit.html',base),compiler=new URL('../artifacts/roclet.wasm',base);
  const fetcher=async url=>new Response(url===editor.href?'candidate':'compiler');
  const fail=()=>{throw Error('network interrupted');};
  const canSwitch=async()=>true;
  try {
    // Reproduce the exact cache format from the previous deployed worker.
    const legacy=cacheName(previous,base),old=await caches.open(legacy);
    await old.put(editor,new Response('previous'));
    await old.put(compiler,new Response('compiler'));
    await old.put(new URL('offline-complete',base),new Response(previous.version));
    await verifyRelease(previous,base);
    await assert.rejects(prepareRelease(candidate,base,{fetcher:url=>url===compiler.href?fail():fetcher(url)}),/interrupted/);
    await assert.rejects(prepareRelease(candidate,base,{fetcher:async()=>new Response('wrong')}),/Integrity/);
    const bad=structuredClone(candidate);
    bad.assets[0].path='../../escape';
    bad.version=await sha256(encode(JSON.stringify(bad.assets)));
    await assert.rejects(prepareRelease(bad,base,{fetcher:fail}),/Invalid offline asset/);
    await verifyRelease(previous,base);
    report('interrupted downloads, invalid paths and hash failures preserve the version 1 release');

    for(let write=1;write<=candidate.assets.length+2;write++) {
      let downloads=0;
      const prepare=()=>prepareRelease(candidate,base,{fetcher:url=>{downloads++;return fetcher(url);}});
      await Promise.all([prepare(),prepare()]);
      assert.equal(downloads,candidate.assets.length);
      await prepareRelease(candidate,base,{fetcher:fail});
      await activateRelease(candidate,base);
      const {active,previous:backup}=await readCatalog(base);
      assert.equal(backup.name,legacy);
      const staged=await caches.open(active.name);
      await staged.put(editor,new Response('corrupt'));
      await assert.rejects(verifyRelease(candidate,base),/Integrity/);
      await assert.rejects(repairRelease(candidate,base,{fetcher:fail}),/interrupted/);
      await assert.rejects(repairRelease(candidate,base,{fetcher,storage:interruptAt(write)}),{name:'QuotaExceededError'});
      assert.equal((await readCatalog(base)).active.name,active.name);
      assert.equal(await (await staged.match(compiler)).text(),'compiler');
      await assert.rejects(bootRelease(base,{canSwitch:async()=>false}),/Close other/);
      assert.equal((await bootRelease(base,{canSwitch})).name,legacy);
      assert.equal((await verifyRelease(previous,base)).files,2);
    }
    report('concurrent installs reuse a verified version, every interrupted same-version repair boots the previous cache');

    await prepareRelease(candidate,base,{fetcher,storage:interruptAt(candidate.assets.length+2,true)});
    const version=candidate.version;
    assert.equal((await bootRelease(base,{version,canSwitch:async()=>false})).name,legacy);
    assert.equal((await bootRelease(base,{version,canSwitch})).release.version,version);
    report('a dropped catalog receipt preserves the stage and an explicit retry waits for the old clients');
    const cache=await caches.open((await readCatalog(base)).active.name);
    await cache.delete(compiler);
    const requested=[];
    await repairRelease(candidate,base,{fetcher:url=>{requested.push(url);return fetcher(url);}});
    assert.deepEqual(requested,[compiler.href]);
    assert.equal((await verifyRelease(candidate,base)).files,2);
    await assert.rejects(bootRelease(base,{rollback:true,canSwitch,storage:interruptAt(1)}),{name:'QuotaExceededError'});
    assert.equal((await bootRelease(base,{canSwitch})).release.version,candidate.version);
    assert.equal(await confirmRelease(candidate,base,'wrong'),false);
    assert(await caches.has(legacy));
    assert(await confirmRelease(candidate,base,candidate.assets[1].sha256));
    assert(!await caches.has(legacy));
    assert.equal((await verifyRelease(candidate,base)).files,2);
    report('repair fetches only missing assets and rollback survives until the new compiler boot is confirmed');
  } finally {
    for(const name of await caches.keys()) if(name.includes(id)) await caches.delete(name);
  }
}
