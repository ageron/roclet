import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Notebook,newDraft,requestFor,validDraft} from '../web/edit-model.mjs';
import {projectFiles} from '../web/project-files.mjs';
import {bundleFiles,importBundle} from '../web/sharing.mjs';
import {zip,utf8,text} from '../web/archive.mjs';
import {sha256} from '../web/offline-cache.mjs';
import {DocumentDraft,DocumentSession} from '../web/document-session.mjs';

test('project modules preserve raw source editing and undo as one notebook change',()=>{
  const session={invalidate(){},stop(){}};
  const notebook=new Notebook(null,{save:async()=>{}},{session,debounce:60000});
  notebook.state=newDraft();notebook.state.autoRun=false;notebook.state.sourceCurrent=true;notebook.state.source='out_1 = Geometry.area';
  notebook.result={status:'ok'};
  notebook.setProjectFile('Geometry.roc','module [area]\narea = 15');
  assert.equal(notebook.result,null);
  assert.equal(notebook.state.sourceCurrent,true);
  assert.equal(requestFor(notebook.state,'evaluate').source,'out_1 = Geometry.area');
  assert.deepEqual(requestFor(notebook.state,'evaluate').files,[{path:'/workspace/Geometry.roc',source:'module [area]\narea = 15'}]);
  notebook.setProjectFile('Geometry.roc','module [area]\narea = 24');
  notebook.undo();assert.equal(notebook.state.files[0].source,'module [area]\narea = 15');
  notebook.removeProjectFile('Geometry.roc');assert.deepEqual(notebook.state.files,[]);
  assert.equal(validDraft({...notebook.state,files:[{path:'../outside.roc',source:''}]}),false);
  notebook.dispose();
});

test('reactive requests carry only a participation flag and reset for another document',async()=>{
  const sent=[];
  const session={invalidate(){},stop(){},request:async request=>{sent.push(request);return {status:'ok',graph:{},model:{cells:[],diagnostics:[]},evaluation:{status:'ok',values:[{root:'out_1',text:'1',reused:true}],events:[]}};}};
  const notebook=new Notebook(null,{save:async()=>{}},{session,debounce:60000});
  notebook.state=newDraft();notebook.state.autoRun=false;
  const result=await notebook.run();await notebook.check();await notebook.run(0);
  assert.equal(notebook.result.evaluation.values[0].reused,true,'results are published as the engine returned them');
  assert.equal(result.evaluation.values.length,1);
  assert.deepEqual(sent.map(r=>r.reactivity),[{reset:true},{},{}]);
  for(const request of sent) for(const key of ['known','previous','current','available','roots']) assert(!(key in request.reactivity));
  assert.equal(sent[2].selectedCell,0);assert.equal(sent[0].forceAll,true);
  await notebook.replace(newDraft('Other'));await notebook.run();
  assert.deepEqual(sent.at(-1).reactivity,{reset:true});
  await notebook.recoveryCopy();await notebook.run();
  assert.deepEqual(sent.at(-1).reactivity,{reset:true});
  await notebook.run();assert.deepEqual(sent.at(-1).reactivity,{});
  notebook.dispose();
});

test('project paths cannot replace the notebook or escape a portable project',()=>{
  for(const path of ['Main.roc','main.roc','../secret.roc','/absolute.roc','nested/../secret.roc','nested//File.roc','C:File.roc','bad\\File.roc']) {
    assert.throws(()=>projectFiles([{path,source:'module []'}]));
  }
  assert.throws(()=>projectFiles([{path:'File.roc',source:''},{path:'File.roc',source:''}]));
  assert.deepEqual(projectFiles([{path:'Shapes/Wall.roc',source:'module [area]\narea = 15'}]),[{path:'Shapes/Wall.roc',source:'module [area]\narea = 15'}]);
});

test('portable bundles retain project sources once and reject modified members',async()=>{
  const display=utf8('module []'),displayHash=await sha256(display),originalFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response(display);
  try {
    const compiler={compilerCommit:'test-compiler',artifacts:{'roclet.wasm':{sha256:'test-wasm'}},inputs:{'vendor/roclet-display/Display.roc':displayHash}};
    const capture={document:{schema:1,title:'Project',format:'roc',preamble:'app [main!] {}',metadata:'',source:'',sourceCurrent:false,mode:'notebook',cells:[{kind:'code',source:'Geometry.area',attributes:'',outputs:[]}],files:[{path:'Geometry.roc',source:'module [area]\narea = 15'}]},source:'Geometry.area',snapshots:[],events:[],compiler:{commit:'test-compiler',wasmSha256:'test-wasm',displaySha256:displayHash},createdAt:'test'};
    const files=await bundleFiles(capture);
    assert.equal(text(files.get('project/Geometry.roc')),'module [area]\narea = 15');
    assert.deepEqual(JSON.parse(text(files.get('document.json'))).files,[{path:'Geometry.roc'}]);
    const imported=await importBundle(await zip(files).arrayBuffer(),compiler);
    assert.deepEqual(imported.record.files,capture.document.files);
    assert.equal(imported.record.autoRun,false);
    files.set('project/Geometry.roc',utf8('module [area]\narea = 24'));
    await assert.rejects(importBundle(await zip(files).arrayBuffer(),compiler),/integrity/i);
  } finally {globalThis.fetch=originalFetch;}
});

test('format switching restores exact draft bytes and invalidates the alternate view after edits',()=>{
  const original='app [main!] {}\r\n\r\n#%%\r\n  1 + 1\r\n';
  const draft=new DocumentDraft(original);
  draft.converted('markdown',{status:'ok',source:'```roc\n1 + 1\n```\n',model:{preamble:'app [main!] {}\r\n',metadata:''}});
  assert.equal(draft.restore('roc'),true);
  assert.equal(draft.source,original);
  draft.restore('markdown');
  draft.edit('```roc\n2 + 2\n```\n');
  assert.equal(draft.restore('roc'),false);
  assert.equal(draft.request('run').context.preamble,'app [main!] {}\r\n');
  draft.open('# New doc','markdown');
  assert.equal(draft.request('run').context,undefined);
  assert.equal(draft.restore('roc'),false);
});

test('an invalid conversion never replaces an editable draft',()=>{
  const draft=new DocumentDraft('# %%\nx = {');
  assert.equal(draft.converted('markdown',{status:'diagnostic',source:'different'}),false);
  assert.equal(draft.source,'# %%\nx = {');
  assert.equal(draft.format,'roc');
});

test('document worker survives completed requests but cancellation rejects late results',async()=>{
  const workers=[];
  class FakeWorker {
    sent=[];
    terminated=false;
    constructor(){workers.push(this);}
    postMessage(value){this.sent.push(value);}
    terminate(){this.terminated=true;}
  }
  const session=new DocumentSession(new ArrayBuffer(1),FakeWorker);
  const first=session.request({source:'old'});
  workers[0].onmessage({data:{ticket:session.pending?.ticket,result:{value:1}}});
  assert.equal((await first).value,1);
  session.invalidate();
  const second=session.request({source:'new'});
  assert.equal(workers.length,1);
  assert.equal(workers[0].sent[1].bytes,undefined);
  const late=workers[0].onmessage;
  const rejected=assert.rejects(second,{name:'AbortError'});
  session.stop();
  await rejected;
  const third=session.request({source:'latest'});
  assert.equal(workers.length,2);
  late({data:{ticket:session.pending?.ticket,result:{value:2}}});
  workers[1].onmessage({data:{ticket:session.pending?.ticket,result:{value:3}}});
  assert.equal((await third).value,3);
  session.stop();
});

// A fresh browser worker receives its message only after the compiler module
// is compiled and hashed, so the session must own the request before that await.
test('a fresh worker posts the request as submitted even if the caller mutates it',async()=>{
  const posted=[];
  class FakeWorker {
    postMessage(value){posted.push(structuredClone(value));}
    terminate(){}
  }
  const originalWorker=globalThis.Worker;
  globalThis.Worker=FakeWorker;
  try {
    // The smallest valid WebAssembly module: magic number and version.
    const session=new DocumentSession(new Uint8Array([0,97,115,109,1,0,0,0]).buffer,FakeWorker);
    const request={operation:'document',action:'evaluate',format:'roc',source:'out_1 = 1',draft:{cells:[{kind:'code',source:'out_1 = 1'}]},files:[{path:'/workspace/Geometry.roc',source:'module [area]\narea = 15'}]};
    const result=session.request(request);
    request.source='out_1 = 999';
    request.draft.cells[0].source='out_1 = 999';
    request.files[0].source='module [area]\narea = 999';
    request.extra=true;
    while(!posted.length) await new Promise(resolve=>setTimeout(resolve,1));
    assert.equal(posted.length,1);
    assert.equal(posted[0].bytes,undefined);
    assert.ok(posted[0].module instanceof WebAssembly.Module);
    assert.deepEqual(posted[0].request,{operation:'document',action:'evaluate',format:'roc',source:'out_1 = 1',draft:{cells:[{kind:'code',source:'out_1 = 1'}]}});
    assert.deepEqual(posted[0].workspace.put,[{path:'/workspace/Geometry.roc',source:'module [area]\narea = 15'}]);
    session.stop();
    await assert.rejects(result,{name:'AbortError'});
  } finally {globalThis.Worker=originalWorker;}
});

// Toolbar activity belongs to the active request, rather than a status string.
function deferred() {
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
const documentResult=()=>({status:'ok',model:{preamble:'app [] {}',metadata:'',cells:[],diagnostics:[]},evaluation:{status:'ok',values:[],events:[]}});
async function waitFor(predicate) {
  for(let i=0;i<100;i++) {if(predicate())return;await new Promise(resolve=>setTimeout(resolve,1));}
  throw new Error('Deferred notebook request did not start');
}
function pendingNotebook(t,options={}) {
  const requests=[];
  const session={
    invalidate(){},
    stop(){for(const request of requests)request.reject(new DOMException('Stopped','AbortError'));},
    request(value,callbacks){const request={...deferred(),value,callbacks};requests.push(request);return request.promise;},
  };
  const notebook=new Notebook(null,{save:async()=>{}},{session,debounce:60000,...options});
  notebook.state=newDraft();notebook.state.autoRun=false;
  t.after(()=>notebook.dispose());
  return {notebook,requests};
}

test('Run remains busy through saving, package loading and evaluation, then becomes ready',async t=>{
  const saved=deferred();
  const {notebook,requests}=pendingNotebook(t);
  notebook.store.save=()=>saved.promise;
  const run=notebook.run();
  assert.equal(notebook.busy,true,'Stop is available while saving before evaluation');
  assert.equal(requests.length,0);
  saved.resolve();await waitFor(()=>requests.length===1);
  requests[0].callbacks.onPackageWaiting(true);
  assert.match(notebook.status,/Waiting for package/);assert.equal(notebook.busy,true);
  requests[0].callbacks.onPackageProgress({phase:'downloading',url:'https://github.com/roc-lang/unicode/releases/download/4.3.1/hash.tar.zst',received:2048});
  assert.equal(notebook.status,'Downloading unicode 4.3.1 · 2 KB received…');assert.equal(notebook.busy,true);
  requests[0].callbacks.onPackageProgress({phase:'verifying',url:'https://github.com/roc-lang/unicode/releases/download/4.3.1/hash.tar.zst'});
  assert.equal(notebook.status,'Verifying unicode 4.3.1…');
  requests[0].callbacks.onPackageWaiting(false);
  assert.equal(notebook.busy,true);
  requests[0].resolve(documentResult());await run;
  assert.equal(notebook.busy,false);
});

test('an older completion cannot clear the activity of a newer Run',async t=>{
  const {notebook,requests}=pendingNotebook(t);
  const older=notebook.run();await waitFor(()=>requests.length===1);
  const newer=notebook.run();await waitFor(()=>requests.length===2);
  const status=notebook.status;requests[0].callbacks.onPackageProgress({phase:'downloading',url:'https://old.example/package.tar.zst'});
  assert.equal(notebook.status,status);
  requests[0].resolve(documentResult());
  assert.equal(await older,null);assert.equal(notebook.busy,true);
  requests[1].resolve(documentResult());await newer;
  assert.equal(notebook.busy,false);
});

test('inspection activity clears after engine errors and edits without exposing stale results',async t=>{
  const {notebook,requests}=pendingNotebook(t);
  const broken=notebook.inspect('view');assert.equal(notebook.busy,true);
  requests[0].reject(new Error('Compiler unavailable'));
  await assert.rejects(broken,/Compiler unavailable/);assert.equal(notebook.busy,false);
  const stale=notebook.inspect('view');assert.equal(notebook.busy,true);
  notebook.editCell(0,'2 + 2');assert.equal(notebook.busy,false);
  const latest=notebook.inspect('view');assert.equal(notebook.busy,true);
  requests[1].resolve(documentResult());await assert.rejects(stale,{name:'AbortError'});
  assert.equal(notebook.busy,true);
  requests[2].resolve(documentResult());await latest;assert.equal(notebook.busy,false);
});

test('package cancellation and request errors restore Run without a stuck busy state',async t=>{
  const {notebook,requests}=pendingNotebook(t);
  const cancelled=notebook.run();await waitFor(()=>requests.length===1);
  requests[0].callbacks.onPackageWaiting(true);
  requests[0].reject(new DOMException('Package picker cancelled','AbortError'));await cancelled;
  assert.equal(notebook.busy,false);assert.match(notebook.status,/Package loading cancelled/);
  const failed=notebook.run();await waitFor(()=>requests.length===2);
  requests[1].reject(new Error('Invalid package hash'));await failed;
  assert.equal(notebook.busy,false);assert.match(notebook.status,/Invalid package hash/);
});

test('Stop and timeout release activity immediately and ignore late package notifications',async t=>{
  const {notebook,requests}=pendingNotebook(t,{timeout:30});
  const cancelled=notebook.run();await waitFor(()=>requests.length===1);
  requests[0].callbacks.onPackageWaiting(true);notebook.stop();
  assert.equal(notebook.busy,false);await cancelled;
  requests[0].callbacks.onPackageWaiting(false);
  assert.equal(notebook.busy,false);assert.match(notebook.status,/Stopped/);
  const timedOut=notebook.run();await waitFor(()=>requests.length===2);await timedOut;
  assert.equal(notebook.busy,false);assert.equal(notebook.state.autoRun,false);assert.match(notebook.status,/Stopped after/);
  const disposed=notebook.run();await waitFor(()=>requests.length===3);
  notebook.dispose();assert.equal(notebook.busy,false);await disposed;
});

test('automatic requests retain one worker and only the latest queued workspace',async()=>{
  const workers=[];
  class Worker {sent=[];constructor(){workers.push(this);}postMessage(value){this.sent.push(value);}terminate(){this.terminated=true;}}
  const session=new DocumentSession(new ArrayBuffer(1),Worker);
  const files=source=>[{path:'/workspace/Geometry.roc',source}];
  const first=session.request({source:'first',files:files('one')},{queue:true});
  const replaced=session.request({source:'replaced',files:files('two')},{queue:true});
  const aborted=assert.rejects(replaced,{name:'AbortError'});
  const last=session.request({source:'last',files:files('three')},{queue:true});
  await aborted;assert.equal(workers.length,1);assert.equal(workers[0].sent.length,1);
  workers[0].onmessage({data:{ticket:session.pending?.ticket,result:{status:'ok'}}});await first;
  assert.equal(workers[0].sent.length,2);assert.equal(workers[0].sent[1].request.source,'last');
  assert.deepEqual(workers[0].sent[1].workspace.put,files('three'));
  workers[0].onmessage({data:{ticket:session.pending?.ticket,result:{status:'ok'}}});await last;
  assert(!workers[0].terminated);session.stop();
});

test('Stop rejects active and queued requests; superseding a slow request restarts only the latest',async()=>{
  const workers=[];
  class Worker {constructor(){workers.push(this);}postMessage(){}terminate(){this.terminated=true;}}
  const session=new DocumentSession(new ArrayBuffer(1),Worker);
  const active=session.request({source:'slow'},{queue:true});
  const activeRejected=assert.rejects(active,{name:'AbortError'});
  session.started=performance.now()-1000;
  const latest=session.request({source:'latest'},{queue:true});
  await activeRejected;assert(workers[0].terminated);assert.equal(workers.length,2);
  workers[1].onmessage({data:{ticket:session.pending?.ticket,result:{status:'ok'}}});await latest;
  const a=session.request({source:'a'},{queue:true}),b=session.request({source:'b'},{queue:true});
  const rejected=Promise.all([assert.rejects(a,{name:'AbortError'}),assert.rejects(b,{name:'AbortError'})]);
  session.stop();await rejected;assert.equal(session.queued,null);
});

test('live previews are presentation-only and source edits revoke their eligibility',async t=>{
  const {notebook,requests}=pendingNotebook(t,{deferScheduling:true});
  const first=notebook.run(undefined,{automatic:true});await waitFor(()=>requests.length===1);
  notebook.setInputValue('frequency',2);
  const second=notebook.run(undefined,{automatic:true});await waitFor(()=>requests.length===2);
  const old=documentResult();requests[0].resolve(old);await first;
  assert.equal(notebook.result,null);assert.equal(notebook.presentation.result,old);
  const current=documentResult();requests[1].resolve(current);await second;
  assert.equal(notebook.result,current);assert.equal(notebook.presentation,null);
  const third=notebook.run(undefined,{automatic:true});await waitFor(()=>requests.length===3);
  notebook.editCell(0,'2 + 2');requests[2].resolve(old);await third;
  assert.equal(notebook.result,null);assert.equal(notebook.presentation,null);
});

test('queued snapshots are owned immediately and dispatch notification waits for the active result',async()=>{
  let worker,dispatched=0;
  class Worker {constructor(){worker=this;}postMessage(value){this.sent=value;}terminate(){}}
  const session=new DocumentSession(new ArrayBuffer(1),Worker);
  const first=session.request({source:'first'},{queue:true});
  const snapshot={source:'owned',files:[{path:'/workspace/New.roc',source:'original'}]};
  const next=session.request(snapshot,{queue:true,onDispatch:()=>dispatched++});
  snapshot.source='mutated';snapshot.files[0].source='mutated';assert.equal(dispatched,0);
  worker.onmessage({data:{ticket:session.pending?.ticket,result:{status:'ok'}}});await first;
  assert.equal(dispatched,1);assert.equal(worker.sent.request.source,'owned');
  assert.equal(worker.sent.workspace.put[0].source,'original');
  worker.onmessage({data:{ticket:session.pending?.ticket,result:{status:'ok'}}});await next;session.stop();
});

test('a late older automatic response cannot become a preview after a current response',async t=>{
  const {notebook,requests}=pendingNotebook(t,{deferScheduling:true});
  const older=notebook.run(undefined,{automatic:true});await waitFor(()=>requests.length===1);
  notebook.setInputValue('frequency',2);
  const newer=notebook.run(undefined,{automatic:true});await waitFor(()=>requests.length===2);
  const current=documentResult();requests[1].resolve(current);await newer;
  requests[0].resolve(documentResult());await older;
  assert.equal(notebook.result,current);assert.equal(notebook.presentation,null);
});

test('a stale save cannot authorize replacing a newer edit when its queued save fails', async t => {
  const {notebook} = pendingNotebook(t);
  const first = deferred(), writes = [];
  notebook.store.save = async record => {
    writes.push(record);
    if (writes.length === 1) await first.promise;
    else throw new Error('Quota exceeded');
  };
  const switching = notebook.replace(newDraft('B'));
  await waitFor(() => writes.length === 1);
  notebook.editCell(0, 'out_1 = 42');
  first.resolve();
  await assert.rejects(switching, /changed while saving/);
  await waitFor(() => notebook.saveStatus.startsWith('Not saved'));
  assert.deepEqual(writes.map(r => r.revision), [1, 2]);
  assert.equal(notebook.state.id, writes[0].id);
  assert.equal(notebook.state.cells[0].source, 'out_1 = 42');
  assert.match(notebook.saveStatus, /Quota exceeded/);
});

test('switch and discard permissions expire across newer saves and draft generations', async t => {
  const {notebook} = pendingNotebook(t);
  const save = deferred();
  notebook.store.save = () => save.promise;
  const keep = notebook.keep();
  const guard = notebook.captureGuard();
  notebook.setAuto(true);
  save.resolve();
  assert.equal(await keep, false);
  assert.equal(notebook.isCurrent(guard), false);
  await notebook.saveChain;

  notebook.store.save = async () => { throw new Error('Conflict'); };
  const refusal = await notebook.replace(newDraft('Other')).catch(error => error);
  assert.equal(refusal.name, 'UnsavedError');
  notebook.editCell(0, 'latest');
  await assert.rejects(refusal.discard(), /changed/);
  assert.equal(notebook.state.cells[0].source, 'latest');
  const current = notebook.captureGuard();
  const same = structuredClone(notebook.state);
  notebook.markDownloaded();
  assert.equal(await notebook.keep(), true);
  await notebook.replace(same);
  assert.equal(notebook.isCurrent(current), false);
  assert.equal(notebook.downloadedCurrent, false);
  assert.equal(await notebook.keep(), false);
});

test('a source download cannot protect portable project modules from a failed save', async t => {
  const {notebook} = pendingNotebook(t);
  notebook.store.save = async () => { throw new Error('Quota exceeded'); };
  notebook.setProjectFile('Util.roc', 'module [x]\nx = 3');
  assert.equal(notebook.needsBundle, true);
  notebook.markDownloaded();
  assert.equal(notebook.downloadedCurrent, false);
  assert.equal(await notebook.keep(), false);
  await assert.rejects(notebook.replace(newDraft('Other')), {name: 'UnsavedError'});
  assert.equal(notebook.state.files[0].path, 'Util.roc');
  notebook.markDownloaded({complete:true});
  assert.equal(await notebook.keep(), true);
  notebook.setProjectFile('Util.roc', 'module [x]\nx = 4');
  assert.equal(notebook.downloadedCurrent, false);
  assert.equal(await notebook.keep(), false);
});

test('auto-run preference survives delayed format conversion, restoration and history', async t => {
  const {notebook, requests} = pendingNotebook(t);
  const writes = [];
  notebook.store.save = async record => writes.push(record);
  notebook.setAuto(true);
  const conversion = notebook.format('markdown');
  notebook.setAuto(false);
  requests[0].resolve({...documentResult(), source:'# Hello'});
  await conversion;
  await notebook.saveChain;
  assert.equal(notebook.state.format, 'markdown');
  assert.equal(notebook.state.source, '# Hello');
  assert.equal(notebook.state.autoRun, false);
  assert.equal(writes.at(-1).autoRun, false);
  assert.equal(notebook.timer, null);
  await notebook.format('roc');
  assert.equal(notebook.state.autoRun, false);
  assert.equal(notebook.timer, null);
  assert.equal(requests.length, 1);
  notebook.setAuto(true);
  notebook.undo();
  assert.equal(notebook.state.format, 'markdown');
  assert.equal(notebook.state.autoRun, true);
  notebook.setAuto(false);
  notebook.undo(true);
  assert.equal(notebook.state.autoRun, false);
  assert.equal(notebook.state.format, 'roc');
});

test('editing while converting cancels stale completion and discards the cached format', async t => {
  const {notebook, requests} = pendingNotebook(t);
  const conversion = notebook.format('markdown');
  notebook.editCell(0, 'out_1 = 9');
  requests[0].resolve({...documentResult(), source:'stale'});
  await assert.rejects(conversion, {name:'AbortError'});
  assert.equal(notebook.state.format, 'roc');
  assert.equal(notebook.state.cells[0].source, 'out_1 = 9');
  const next = notebook.format('markdown');
  requests[1].resolve({...documentResult(), source:'fresh'});
  await next;
  notebook.editSource('changed');
  const back = notebook.format('roc');
  requests[2].resolve({...documentResult(), source:'out_1 = 10'});
  await back;
  assert.equal(notebook.state.source, 'out_1 = 10');
});

test('source view renders cells-only format snapshots before restoring them', async t => {
  const {notebook, requests} = pendingNotebook(t);
  notebook.editCell(0, 'out_1 = 42');
  const markdown = notebook.format('markdown');
  requests[0].resolve({...documentResult(), source:'```roc\nout_1 = 42\n```'});
  await markdown;
  await notebook.mode('source');
  const restoring = notebook.format('roc');
  assert.equal(requests[1].value.format, 'roc');
  assert.equal(requests[1].value.target, 'roc');
  assert.equal(requests[1].value.draft.cells[0].source, 'out_1 = 42');
  requests[1].resolve({...documentResult(), source:'out_1 = 42'});
  await restoring;
  assert.equal(notebook.state.mode, 'source');
  assert.equal(notebook.state.sourceCurrent, true);
  assert.equal(notebook.state.source, 'out_1 = 42');
  assert.equal(requestFor(notebook.state, 'evaluate').source, notebook.state.source);
  await notebook.format('markdown');
  assert.equal(requests.length, 2, 'the Markdown snapshot is already exact');
});

for (const outcome of ['success', 'failure', 'disabled']) {
  test(`enabling auto during conversion waits for completion (${outcome})`, async t => {
    const {notebook, requests} = pendingNotebook(t, {debounce: 0});
    const conversion = notebook.format('markdown');
    notebook.setAuto(true);
    // Turn the event loop with the converter still waiting. A running
    // debounce here would have invalidated that request.
    assert.equal(notebook.timer, null);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(requests.length, 1);
    if (outcome === 'disabled') notebook.setAuto(false);
    if (outcome === 'failure') {
      requests[0].reject(new Error('Cannot convert'));
      await assert.rejects(conversion, /Cannot convert/);
    } else {
      requests[0].resolve({...documentResult(), source:'# Hello'});
      await conversion;
    }
    assert.equal(notebook.state.format, outcome === 'failure' ? 'roc' : 'markdown');
    if (outcome === 'disabled') {
      assert.equal(notebook.timer, null);
      assert.equal(requests.length, 1);
    } else {
      await waitFor(() => requests.length === 2);
      assert.equal(requests[1].value.action, 'evaluate');
      assert.equal(requests[1].value.format, notebook.state.format);
      requests[1].resolve(documentResult());
      await waitFor(() => !notebook.busy);
    }
  });
}

test('saving and automatic preference updates expose only confirmed recovery', async t => {
  const {notebook} = pendingNotebook(t);
  await notebook.persist();
  assert.equal(notebook.savedCurrent, true);
  const save = deferred();
  notebook.store.save = () => save.promise;
  notebook.setAuto(true);
  assert.equal(notebook.savedCurrent, false);
  save.resolve();
  await notebook.saveChain;
  assert.equal(notebook.savedCurrent, true);
  notebook.editCell(0, 'out_1 = 42');
  assert.equal(notebook.savedCurrent, false);
});

test('superseded startup cannot restart the clock after stop or disposal', async t => {
  for (const cancel of ['stop', 'dispose']) {
    const save = deferred();
    const {notebook} = pendingNotebook(t);
    notebook.store.save = () => save.promise;
    const opened = notebook.replace(newDraft('B'), {discard:true});
    notebook[cancel]();
    save.resolve();
    await assert.rejects(opened, {name:'AbortError'});
    assert.equal(notebook.timer, null);
  }
});

test('a delayed durable write retains just the newest unsent automatic snapshot',async t=>{
  const {notebook}=pendingNotebook(t);
  const first=deferred(), last=deferred(), sent=[];
  notebook.store.save=record=>{
    sent.push(record.inputValues.width);
    return sent.length===1 ? first.promise : last.promise;
  };
  notebook.setInputValue('width',5);
  await waitFor(()=>sent.length===1);
  notebook.setInputValue('width',6);
  const superseded=notebook.lastPersist.promise;
  notebook.setInputValue('width',7);
  assert.equal(await superseded,false);
  first.resolve();
  await waitFor(()=>sent.length===2);
  assert.equal(notebook.savedCurrent,false);
  assert.deepEqual(sent,[5,7]);
  last.resolve();
  assert.equal(await notebook.lastPersist.promise,true);
  assert.equal(notebook.savedCurrent,true);
});

test('a replacement cannot truncate offsets, split a surrogate or forge a lazy handle', async t => {
  let writes=0;
  const notebook=new Notebook(null,{save:async()=>{writes++;}},{session:{invalidate(){},stop(){}},deferScheduling:true});
  t.after(()=>notebook.dispose());
  await notebook.initialize({fresh:true});
  const initial=notebook.state;
  for (const anchor of [-1,1,1.5,2**32,NaN]) {
    assert.throws(()=>notebook.editCell(0,'😀',false,{ranges:[{anchor,head:2}]}));
  }
  assert.throws(()=>notebook.editCell(0,{words:[0,0,1,0,0,0,0,1,0,0],read:()=>'another value'}));
  assert.equal(notebook.state,initial);
  assert.equal(writes,1);
  assert(!notebook.canUndo);
  notebook.editCell(0,'😀',false,{ranges:[{anchor:2,head:0}]});
  await notebook.saveChain;
  assert.equal(writes,2);
});

test('composition starting during a switch or close barrier keeps the current notebook', async t => {
  let gate;
  const notebook=new Notebook(null,{save:()=>gate?.promise},{session:{invalidate(){},stop(){}},deferScheduling:true});
  t.after(()=>notebook.dispose());
  await notebook.initialize({fresh:true});
  const id=notebook.state.id;
  gate=Promise.withResolvers();
  const switching=notebook.replace(newDraft());
  notebook.composition(true);
  gate.resolve();
  await assert.rejects(switching,/Finish composing/);
  assert.equal(notebook.state.id,id);
  notebook.composition(false);
  gate=Promise.withResolvers();
  const keeping=notebook.keep();
  notebook.composition(true);
  gate.resolve();
  assert.equal(await keeping,false);
});

test('history keeps widget generations with snapshots and releases abandoned redo entries', t => {
  const {notebook}=pendingNotebook(t);
  notebook.setInputValue('width', 5);
  const generation=notebook.widgetEpoch;
  notebook.undo();
  assert.equal(notebook.canUndo, false);
  assert.equal(notebook.canRedo, true);
  notebook.undo(true);
  assert.equal(notebook.widgetEpoch, generation);
  assert.equal(notebook.state.inputValues.width, 5);
  notebook.editCell(0, 'out_1 = 5');
  notebook.undo();
  assert.notEqual(notebook.widgetEpoch, generation);
  assert.equal(notebook.canRedo, true);
  notebook.setTitle('Branch');
  assert.equal(notebook.canRedo, false);
  notebook.undo(true);
  assert.equal(notebook.state.title, 'Branch');
  assert.equal(notebook.state.cells[0].source, '');
});
