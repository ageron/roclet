import {draftRecovery} from '../draft-recovery.mjs';
import {assert} from '../harness.mjs';
import {zip,unzip,utf8,text,crc32} from '../../web/files/archive.mjs';
import {captureExport,exportBundle,importBundle,exportReport,exportSite} from '../../web/files/sharing.mjs';
import {sha256} from '../../web/storage/offline-cache.mjs';
import {offlineRecovery} from '../offline-recovery.mjs';
import {DraftStore} from '../../web/storage/edit-store.mjs';
import {Notebook,newDraft,makeCell} from '../../web/notebook/edit-model.mjs';
const $=id=>document.getElementById(id);let count=0,notebook,store1,store2;
const report=message=>{$('log').textContent+=`PASS ${message}\n`;$('status').textContent=`${++count} checks passed…`;};
const name=`roclet-m3-test-${crypto.randomUUID()}`;
try {
  assert.equal(crc32(utf8('123456789')),0xcbf43926);
  const archive=zip(new Map([['notebook.roc',utf8('# %%\n"🙂"')],['notes/α.md',utf8('# Heading')]]));
  const entries=await unzip(await archive.arrayBuffer());assert.equal(text(entries.get('notebook.roc')),'# %%\n"🙂"');assert.equal(text(entries.get('notes/α.md')),'# Heading');
  const corrupt=new Uint8Array(await archive.arrayBuffer());corrupt[42]^=1;await assert.rejects(unzip(corrupt));
  assert.throws(()=>zip(new Map([['../escape','no']])),/path/);await assert.rejects(unzip(await archive.arrayBuffer(),{maxBytes:16}),/size/);
  report('ZIP round trips Unicode; corrupt archives, traversal and oversized input are rejected');
  await offlineRecovery(report);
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
  for(const name of ['joy-runtime.mjs','home.wasm','studio.wasm','editor.wasm','playground.wasm','guide.wasm','ports/home-ports.mjs','ports/toolbar-ports.mjs','guide.mjs']) {
    assert(siteRelease.assets.some(asset=>asset.path===name), 'Missing offline site dependency: '+name);
  }
  for(const a of siteRelease.assets) {const path=a.path.startsWith('../')?a.path.slice(3):`web/${a.path}`;assert.equal(await sha256(siteFiles.get(path)),a.sha256);}
  report('interactive site includes all editor/compiler assets, notices and a publication covered by its offline manifest');
  $('status').textContent=`PASS — ${count} M3 contracts`;document.documentElement.dataset.result='pass';
}catch(error){$('status').textContent='FAIL';$('log').textContent+=error.stack??error.message;document.documentElement.dataset.result='fail';}
finally {notebook?.dispose();store1?.close();store2?.close();indexedDB.deleteDatabase(name);}
