import {draftRecovery} from '../tests/draft-recovery.mjs';
import {assert} from '../tests/harness.mjs';
import {zip,unzip,utf8,text,crc32} from './archive.mjs';
import {captureExport,exportBundle,importBundle,exportReport,exportSite} from './sharing.mjs';
import {prepareRelease,verifyRelease,repairRelease,sha256,cacheName} from './offline-cache.mjs';
import {DraftStore} from './edit-store.mjs';
import {Notebook,newDraft,makeCell} from './edit-model.mjs';
const $=id=>document.getElementById(id);let count=0,notebook,store1,store2;
const report=message=>{$('log').textContent+=`PASS ${message}\n`;$('status').textContent=`${++count} checks passed…`;};
const name=`roclet-m3-test-${crypto.randomUUID()}`,base=new URL(`./${name}/`,location.href).href;
const release=(version,assets)=>({schema:1,version,assets});
const releaseNames=[];
try {
  assert.equal(crc32(utf8('123456789')),0xcbf43926);
  const archive=zip(new Map([['notebook.roc',utf8('# %%\n"🙂"')],['notes/α.md',utf8('# Heading')]]));
  const entries=await unzip(await archive.arrayBuffer());assert.equal(text(entries.get('notebook.roc')),'# %%\n"🙂"');assert.equal(text(entries.get('notes/α.md')),'# Heading');
  const corrupt=new Uint8Array(await archive.arrayBuffer());corrupt[42]^=1;await assert.rejects(unzip(corrupt));
  assert.throws(()=>zip(new Map([['../escape','no']])),/path/);await assert.rejects(unzip(await archive.arrayBuffer(),{maxBytes:16}),/size/);
  report('ZIP round trips Unicode; corrupt archives, traversal and oversized input are rejected');
  const files=new Map([['a.mjs',utf8('export const a=1;')],['b.wasm',new Uint8Array([0,97,115,109])]]),assets=[];
  for(const [path,bytes] of files) assets.push({path,bytes:bytes.length,sha256:await sha256(bytes)});
  const fetcher=async url=>new Response(files.get(new URL(url).pathname.split('/').at(-1)),{headers:{'Content-Type':'application/octet-stream'}});
  const old=release('old',assets),next=release('next',assets);releaseNames.push(old,next);
  await prepareRelease(old,base,{fetcher});assert.equal((await verifyRelease(old,base)).files,2);
  await assert.rejects(prepareRelease(next,base,{fetcher:async url=>{if(url.endsWith('b.wasm')) throw new Error('Network interrupted');return fetcher(url);}}),/interrupted/);
  assert.equal((await verifyRelease(old,base)).version,'old');assert(!await caches.has(cacheName(next,base)));
  report('interrupted offline updates leave the previous complete release usable');
  await assert.rejects(prepareRelease(next,base,{fetcher:async()=>new Response('wrong')}),/Integrity/);
  assert.equal((await verifyRelease(old,base)).version,'old');
  const quotaStorage={open:async()=>({delete:async()=>{},put:async()=>{throw new DOMException('No space','QuotaExceededError');}}),delete:async()=>{}};
  await assert.rejects(prepareRelease(next,base,{fetcher,storage:quotaStorage}),/No space/);assert.equal((await verifyRelease(old,base)).files,2);
  report('hash mismatch and quota exhaustion never commit a partial release');
  const oldCache=await caches.open(cacheName(old,base));await oldCache.put(new URL('a.mjs',base),new Response('corrupt'));
  await assert.rejects(verifyRelease(old,base),/Integrity/);
  await assert.rejects(repairRelease(old,base,{fetcher:async()=>{throw new Error('offline');}}),/offline/);
  assert(await oldCache.match(new URL('b.wasm',base)));
  await repairRelease(old,base,{fetcher});assert.equal((await verifyRelease(old,base)).files,2);
  report('missing/corrupt cache members invalidate readiness; repair preserves the remaining files');
  await draftRecovery(report);
  store1=new DraftStore(name);store2=new DraftStore(name);const record=newDraft('Concurrency');record.autoRun=false;
  await store1.save(record);const other=await store2.get(record.id);record.cells[0].source='saved by first';await store1.save(record);
  await store2.list();other.cells[0].source='unsaved second';await assert.rejects(store2.save(other),/Another tab/);
  assert.equal((await store1.get(record.id)).cells[0].source,'saved by first');
  const recovery={...other,id:crypto.randomUUID()};await store2.save(recovery);assert.equal((await store1.get(recovery.id)).cells[0].source,'unsaved second');
  report('stale tabs cannot overwrite newer drafts; a recovery copy preserves the losing edits');
  await assert.rejects(store1.transact('readwrite',s=>{const req=s.put({...record,title:'should roll back'});req.onsuccess=()=>s.transaction.abort();return req;}));
  assert.equal((await store1.get(record.id)).title,'Concurrency');
  report('aborted IndexedDB writes roll back; the previous saved draft remains readable');
  const compiler=await fetch('../artifacts/manifest.json').then(r=>r.json()),bytes=await fetch('../artifacts/roclet.wasm').then(r=>r.arrayBuffer());
  notebook=new Notebook(bytes,{save:async()=>{},list:async()=>[]},{debounce:60000});notebook.state=newDraft('Portable area',true);notebook.state.autoRun=false;
  let result=await notebook.run();assert.equal(result.status,'ok');assert.deepEqual(result.evaluation.values.map(v=>v.text),['15.0','15.0']);
  const capture=await captureExport(notebook,compiler,{results:true,debug:true}),bundle=await exportBundle(capture),imported=await importBundle(await bundle.arrayBuffer(),compiler);
  assert.equal(imported.record.title,'Portable area');assert.equal(imported.record.autoRun,false);assert(imported.record.cells.every(c=>!notebook.state.cells.some(old=>old.key===c.key)));assert.equal(imported.record.savedResults.snapshots.length,2);
  const bundleEntries=await unzip(await bundle.arrayBuffer());assert(!text(bundleEntries.get('document.json')).includes(notebook.state.id));
  const fixture=document.createElement('a');fixture.textContent='Portable test bundle';fixture.download='portable-test.roclet.zip';fixture.href='data:application/zip;base64,'+btoa(String.fromCharCode(...new Uint8Array(await bundle.arrayBuffer())));document.body.append(fixture);
  report('portable bundles preserve cells, code, compiler identity and selected snapshots without browser IDs or automatic execution');
  const second=new Notebook(bytes,{save:async()=>{},list:async()=>[]},{debounce:60000});second.state=imported.record;result=await second.run();assert.deepEqual(result.evaluation.values.map(v=>v.text),['15.0','15.0']);second.dispose();
  report('an independent import recomputes the same values using the shared WASM core');
  const mismatched=structuredClone(compiler);mismatched.artifacts['roclet.wasm'].sha256='0'.repeat(64);await assert.rejects(importBundle(await bundle.arrayBuffer(),mismatched),/compiler version/);
  bundleEntries.set('document.json',utf8('{}'));await assert.rejects(importBundle(await zip(bundleEntries).arrayBuffer(),compiler),/integrity/);
  report('compiler mismatches and modified bundle members fail before replacing a notebook');
  notebook.editCell(2,'width = 8\nheight = 3');const stale=await captureExport(notebook,compiler,{results:true,debug:true});assert.equal(stale.snapshots.length,0);assert.equal(stale.events.length,0);
  const reportHtml=await (await exportReport(capture)).text();const dom=new DOMParser().parseFromString(reportHtml,'text/html');assert.equal(dom.querySelectorAll('script,img,iframe').length,0);assert.match(dom.body.textContent,/15\.0/);assert(dom.querySelector('meta[http-equiv="Content-Security-Policy"]'));
  capture.document.title='<script>bad()</script>';capture.model.cells.push({kind:'code',source:'<img src=x onerror=bad()>'});const hostile=new DOMParser().parseFromString(await (await exportReport(capture)).text(),'text/html');assert.equal(hostile.querySelectorAll('script,img').length,0);assert.match(hostile.body.textContent,/<img src=x/);
  report('exports never label stale values current; static reports escape source/title and contain no executable notebook scripts');
  // Sites include the compiler; self-hosted builds can exceed 64 MiB. Match
  // the site writer's bound without changing portable document import limits.
  const site=await exportSite(capture),siteFiles=await unzip(await site.arrayBuffer(),{maxBytes:128*1024*1024});
  assert(siteFiles.has('index.html'));assert(siteFiles.has('artifacts/roclet.wasm'));assert(siteFiles.has('web/published.roclet.zip'));
  const siteRelease=JSON.parse(text(siteFiles.get('web/offline-release.json')));
  for(const name of ['signals.mjs','studio.wasm','editor.wasm','playground.wasm','guide.wasm','toolbar-ports.mjs','guide.mjs']) {
    assert(siteRelease.assets.some(asset=>asset.path===name), 'Missing offline site dependency: '+name);
  }
  for(const a of siteRelease.assets) {const path=a.path.startsWith('../')?a.path.slice(3):`web/${a.path}`;assert.equal(await sha256(siteFiles.get(path)),a.sha256);}
  report('interactive site includes all editor/compiler assets, notices and a publication covered by its offline manifest');
  $('status').textContent=`PASS — ${count} M3 contracts`;document.documentElement.dataset.result='pass';
}catch(error){$('status').textContent='FAIL';$('log').textContent+=error.stack??error.message;document.documentElement.dataset.result='fail';}
finally {notebook?.dispose();store1?.close();store2?.close();indexedDB.deleteDatabase(name);for(const r of releaseNames) await caches.delete(cacheName(r,base));}
