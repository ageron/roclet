import { Notebook, newDraft, makeCell } from '../../web/notebook/edit-model.mjs';
import { replaceMatches } from '../../web/notebook/notebook-search.mjs';
import { DraftStore } from '../../web/storage/edit-store.mjs';
import { renderMarkdown } from '../../web/rendering/markdown-view.mjs';
import { DocumentSession } from '../../web/compiler/document-session.mjs';
import { assert } from '../harness.mjs';
const status = document.getElementById('status'), log = document.getElementById('log');
const report = text => { log.textContent += `PASS ${text}\n`; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async predicate => { for (let i = 0; i < 100; i++) { if (predicate()) return; await sleep(10); } throw new Error('Timed out waiting for test setup'); };
let notebook, recovered, markdownSession, store;
try {
  status.textContent = 'Checking revision and persistence races';
  const recent = newDraft('Most recent'), older = newDraft('Chosen notebook'), savedLaunches = [];
  const launchStore = {list:async()=>[recent,older],get:async id=>id===older.id?older:undefined,save:async record=>savedLaunches.push(record.id)};
  const launchSession = {invalidate(){},stop(){},dispose(){}};
  const launchNotebook = new Notebook(null,launchStore,{session:launchSession});
  await launchNotebook.initialize({fresh:true});
  assert.equal(launchNotebook.state.title,'Untitled');assert.equal(launchNotebook.state.cells.length,1);assert.equal(launchNotebook.state.cells[0].source,'');
  assert.notEqual(launchNotebook.state.id,recent.id);launchNotebook.cancelPending();
  await launchNotebook.initialize({id:older.id});assert.equal(launchNotebook.state.id,older.id);launchNotebook.cancelPending();
  assert(!savedLaunches.includes(recent.id));
  const savesBefore=savedLaunches.length;let missing=false;
  try {await launchNotebook.initialize({id:'missing'});}catch{missing=true;}
  assert(missing);assert.equal(savedLaunches.length,savesBefore);launchNotebook.dispose();
  report('home launches create an empty notebook, reopen the chosen draft, and never overwrite a recent draft for a missing ID');

  const calls = [], pending = [];
  const memoryStore = { save: async state => { calls.push(`save:${state.revision}`); }, list: async () => [] };
  const mock = { invalidate() {}, stop() {}, request(request) { calls.push('evaluate'); return new Promise((resolve,reject) => pending.push({request,resolve,reject})); } };
  const fake = new Notebook(null, memoryStore, {session:mock,timeout:5000}); fake.state = newDraft(); fake.state.autoRun = false;
  const first = fake.run(); await until(() => pending.length === 1);
  assert.equal(calls[0], 'save:1'); assert.equal(calls[1], 'evaluate');
  fake.editCell(0, '2 + 2'); assert.equal(fake.result, null);
  const second = fake.run(); await until(() => pending.length === 2);
  assert(!('selectedCell' in pending[1].request));
  const fresh = {status:'ok',model:{cells:[],diagnostics:[]},evaluation:{status:'ok',values:[{root:'out_1',text:'4.0'}],events:[]}};
  pending[1].resolve(fresh); await second; pending[0].resolve({status:'ok',old:true}); await first;
  assert.equal(fake.result, fresh);
  report('autosave precedes evaluation; superseded results cannot replace the current revision');
  const rerun = fake.run(0); await until(() => pending.length === 3);
  assert.equal(pending[2].request.selectedCell,0);
  assert.equal(fake.result, fresh, 'Starting a cell run must not clear valid outputs');
  fake.editCell(0, '3 + 3'); assert.equal(fake.result, null);
  pending[2].resolve(fresh); await rerun; assert.equal(fake.result, null);
  const replacement = fake.run(); await until(() => pending.length === 4);
  pending[3].resolve(fresh); await replacement;
  const brokenWorker = fake.run(0); await until(() => pending.length === 5);
  pending[4].reject(new Error('Worker failed')); await brokenWorker;
  assert.equal(fake.result, null); assert.match(fake.status,/Run failed: Worker failed/);
  report('manual runs keep outputs while pending; edits, stale replies and worker failures cannot resurrect them');
  fake.editCell(0,'a =');assert.equal(fake.diagnosticsDeferred,true);
  fake.finishEditing();await until(()=>pending.length===6);
  assert.equal(fake.diagnosticsDeferred,false);assert.equal(pending[5].request.action,'analyze');
  fake.editCell(0,'a = 3');pending[5].resolve({status:'diagnostic',model:{cells:[],diagnostics:[]}});await sleep(0);
  assert.equal(fake.result,null);assert.equal(fake.diagnosticsDeferred,true);
  const checked=fake.check();await until(()=>pending.length===7);
  pending[6].resolve({status:'ok',model:{cells:[],diagnostics:[]},evaluation:{status:'ok',events:[]}});await checked;
  assert.equal(fake.diagnosticsDeferred,true);
  const afterCheck=fake.run(0);await until(()=>pending.length===8);
  assert.equal(pending[7].request.selectedCell,0);assert.equal(fake.diagnosticsDeferred,false);
  pending[7].resolve(fresh);await afterCheck;fake.dispose();
  report('leaving manual edits checks without evaluating; resumed edits reject late diagnostics and checked-only snapshots cannot skip recomputation');
  const inspecting = new Notebook(null, memoryStore, {session:mock}); inspecting.state=newDraft(); inspecting.state.autoRun=false;
  inspecting.state.sourceCurrent=true; inspecting.state.source='# %%\n2 # => saved'; inspecting.state.cells=[makeCell('code','2')];
  const inspection=inspecting.inspect('parse','roc',{draft:true});
  assert.equal(pending.at(-1).request.action,'parse'); assert.equal(pending.at(-1).request.source,'');
  assert.equal(pending.at(-1).request.draft.cells[0].source,'2');
  const staleInspection=assert.rejects(inspection,{name:'AbortError'});
  inspecting.editCell(0,'3'); pending.at(-1).resolve({status:'ok',model:{cells:[],diagnostics:[]}}); await staleInspection;
  assert.equal(inspecting.state.cells[0].source,'3'); inspecting.dispose();
  report('structural edits parse editable sources without saved snapshots and reject stale syntax after another edit');
  const writes = [];
  const saving = new Notebook(null, { save: () => new Promise(resolve => writes.push(resolve)) }, {session:mock});
  saving.state = newDraft();
  const earlierSave = saving.persist(); await until(() => writes.length === 1);
  saving.state.autoRun = false; const latestSave = saving.persist(); writes[0](); await earlierSave;
  assert.equal(saving.saveStatus, 'Saving in this browser…'); await until(() => writes.length === 2);
  writes[1](); await latestSave; assert.equal(saving.saveStatus,'Saved in this browser');
  saving.dispose();
  const unavailable = new Notebook(null,{save:async()=>{throw new Error('Quota exceeded');}},{session:mock});
  unavailable.state=newDraft(); assert.equal(await unavailable.persist(),false); assert.match(unavailable.saveStatus,/Not saved: Quota exceeded/); unavailable.dispose();
  report('save status waits for the newest transaction and never hides a storage failure');

  const sources=[{key:'a',source:'Cat cat cat. 12'},{key:'b',source:'cat'}];
  const search = data => new Promise((resolve,reject)=>{
    const worker=new Worker('./notebook/notebook-search-worker.mjs',{type:'module'});
    worker.onmessage=({data})=>{worker.terminate();resolve(data);};worker.onerror=error=>{worker.terminate();reject(error);};
    worker.postMessage({sources,query:'cat',replacement:'dog',...data});
  });
  assert.equal((await search({})).matches.length,4);
  assert.equal((await search({caseSensitive:true})).matches.length,3);
  assert.equal((await search({query:'cat.'})).matches.length,1);
  assert.equal((await search({query:'[',regex:true})).error.length>0,true);
  const capture=await search({query:'(c)(at)',regex:true,replacement:'$2-$1-$$'});
  assert.deepEqual([...replaceMatches(sources,capture.matches,'$2-$1-$$').values()],['at-C-$ at-c-$ at-c-$. 12','at-c-$']);
  assert.equal((await search({query:'(?=cat)',regex:true})).matches.length,4);
  const lookbehind=await search({query:'(?<= )12',regex:true,replacement:'[$&]'});
  assert.equal(replaceMatches(sources,lookbehind.matches,'[$&]').get('a'),'Cat cat cat. [12]');
  report('notebook search supports literal text, case, captures, lookarounds, zero-width matches and invalid patterns');

  const bytes = await fetch('../artifacts/roclet.wasm').then(r => r.arrayBuffer());
  const name = `roclet-test-${crypto.randomUUID()}`;
  store = new DraftStore(name);
  notebook = new Notebook(bytes, store, {debounce:60000});
  await notebook.initialize(); notebook.setAuto(false);
  status.textContent = 'Checking reactive notebook snapshots';
  let result = await notebook.run();
  assert.equal(result.status,'ok'); assert.deepEqual(result.evaluation.values.map(v=>v.text),['15.0','15.0']);
  assert.deepEqual(result.evaluation.events.map(e=>[e.cell,e.root,e.message]),[[3,'out_dimensions','15.0']]);
  report('wall-area notebook evaluates forward references and attributes debug to its root cell');
  notebook.editCell(2,'width = 8\nheight = 3');
  result = await notebook.run(); assert.deepEqual(result.evaluation.values.map(v=>v.text),['24.0','24.0']);
  fixture(notebook,s=>{ s.cells = [...s.cells].reverse(); });
  result = await notebook.run(); assert.deepEqual(result.evaluation.values.map(v=>v.text),['24.0','24.0']); assert.equal(result.evaluation.events[0].cell,0);
  report('editing width updates both results; moving cells preserves computation and moves debug attribution');
  const dimensions = notebook.state.cells.findIndex(c=>c.source.startsWith('width'));
  fixture(notebook,s=>{s.cells.splice(dimensions,1);}); result = await notebook.run();
  assert.equal(result.status,'diagnostic'); assert.deepEqual(result.evaluation.values,[]);
  notebook.undo(); result = await notebook.run(); assert.equal(result.status,'ok');
  report('deletion fails visibly with no stale values; undo restores a runnable snapshot');
  await notebook.persist(); const recoveredId = notebook.state.id; notebook.dispose();
  recovered = new Notebook(bytes,store,{debounce:60000}); await recovered.initialize(); recovered.setAuto(false);
  assert.equal(recovered.state.id,recoveredId); assert(recovered.state.cells.some(c=>c.source.includes('width = 8'))); assert.equal(recovered.result,null);
  result = await recovered.run(); assert.deepEqual(result.evaluation.values.map(v=>v.text),['24.0','24.0']);
  report('IndexedDB reopening restores the draft, never cached current results');
  await recovered.mode('source'); const original = recovered.state.source;
  await recovered.format('markdown'); await recovered.format('roc'); assert.equal(recovered.state.source,original);
  await recovered.mode('notebook'); assert(recovered.state.cells.some(c=>c.source.includes('width = 8')));
  report('source/notebook views and two format switches retain document contents');
  fixture(recovered,s=>{s.cells=[makeCell('code','# still a code cell'),makeCell('markdown','# A heading')];});
  result=await recovered.inspect('view'); assert.equal(result.model.cells[0].kind,'code'); assert.match(result.source,/# %% code/);
  report('code-cell kind stays stable while it contains only comments');
  const opened = '# %%\nout_1 = 2 # => saved\n';
  await recovered.open(opened,'snapshots.roc'); recovered.setAuto(false);
  fixture(recovered,s=>{s.cells.push(makeCell('markdown','Notes'));}); result=await recovered.run(); assert.equal(result.status,'ok');
  assert(!result.model.diagnostics.some(d=>d.code==='duplicate-snapshot'));
  report('imported saved-output comments survive editing without duplicate snapshots');

  status.textContent = 'Checking deferred reactive execution';
  fixture(recovered,s=>{s.cells=[makeCell('code','a = 3\nb')];});
  result=await recovered.run(0);assert.equal(result.status,'diagnostic');
  fixture(recovered,s=>{s.cells.push(makeCell('code','b = a + 1\na'));});
  assert.equal(recovered.state.autoRun,false);assert.equal(recovered.result,null);
  // A manual-mode check may finish while the user is deciding what to run.
  await recovered.check();assert.equal(recovered.result.status,'ok');assert.deepEqual(recovered.result.evaluation.values,[]);
  result=await recovered.run(1);assert.equal(result.status,'ok');
  assert.deepEqual(result.evaluation.values.map(v=>v.text),['4.0','3.0']);
  recovered.editCell(0,'a = 8\nb');assert.equal(recovered.result,null);
  result=await recovered.run(1);assert.deepEqual(result.evaluation.values.map(v=>v.text),['9.0','8.0']);
  fixture(recovered,s=>{s.cells.reverse();});
  result=await recovered.run(0);assert.deepEqual(result.evaluation.values.map(v=>v.text),['8.0','9.0']);
  report('manual Run cell repairs a missing dependency and refreshes both outputs after edits, independent of cell order');
  fixture(recovered,s=>{s.cells=[makeCell('code','a = 3'),makeCell('code','b = a + 1\nb'),makeCell('code','b * 2')];});
  result=await recovered.run(0);assert.deepEqual(result.evaluation.values.map(v=>v.text),['4.0','8.0']);
  recovered.editCell(0,'a = 5');assert.equal(recovered.result,null);
  result=await recovered.run(0);assert.deepEqual(result.evaluation.values.map(v=>v.text),['6.0','12.0']);
  const manualValues=result.evaluation.values;
  recovered.setAuto(true);await recovered.run();recovered.setAuto(false);
  assert.deepEqual(recovered.result.evaluation.values,manualValues);
  report('running an edited definition-only cell updates transitive outputs and agrees with a complete automatic run');

  status.textContent = 'Checking manual cell result retention';
  fixture(recovered,s=>{s.cells=[
    makeCell('code','a = 5\nout_a = {\n    dbg b\n    b + 1\n}'),
    makeCell('code','b = 10\nout_b = {\n    dbg a\n    a + 2\n}'),
    makeCell('code','unused = 0'),
  ];});
  const observations = () => ({values:recovered.result.evaluation.values.map(v=>[v.root,v.text]),events:recovered.result.evaluation.events.map(e=>[e.cell,e.root,e.message])});
  const both = {values:[['out_a','11.0'],['out_b','7.0']],events:[[0,'out_a','10.0'],[1,'out_b','5.0']]};
  await recovered.run(1);assert.deepEqual(observations(),both);
  result = await recovered.run(0);
  // Participating requests return every current observation. Execution metrics
  // identify the forced root; the other root's presentation comes from reuse.
  assert.deepEqual(result.evaluation.evaluated_roots,['out_a']);
  assert.deepEqual(result.plan.evaluate,['out_a']);assert.deepEqual(result.plan.reused,['out_b']);
  assert.deepEqual(result.evaluation.values.map(v=>[v.root,v.reused]),[['out_a',false],['out_b',true]]);
  assert.deepEqual(result.evaluation.events.map(e=>[e.root,e.reused]),[['out_a',false],['out_b',true]]);
  assert.deepEqual(observations(),both);
  await recovered.run(1); await recovered.run(0); await recovered.run(2);
  assert.deepEqual(observations(),both); assert.match(recovered.status,/2 results/);
  assert.deepEqual(recovered.result.evaluation.events.map(e=>e.sequence),[0,1]);
  await recovered.run(); assert.deepEqual(observations(),both);
  await recovered.run(1); assert.deepEqual(observations(),both);
  report('mutually dependent cells retain both outputs in manual mode; reruns replace debug, definition-only cells retain results, Run all agrees');
  recovered.editCell(0,'a = 6\nout_a = b + 1'); assert.equal(recovered.result,null);
  await recovered.run(1);
  assert.deepEqual(recovered.result.evaluation.values.map(v=>[v.root,v.text]),[['out_a','11.0'],['out_b','8.0']]);
  recovered.undo(); assert.equal(recovered.result,null); await recovered.run(0);
  assert.deepEqual(observations(),both);
  report('edits and undo clear the accumulated result set; manual runs refresh every dirty output without merging older revisions');

  status.textContent = 'Checking safe Markdown rendering';
  markdownSession = new DocumentSession(bytes);
  const parsed = await markdownSession.request({operation:'markdown',source:'# Heading\n\n**Bold** and [unsafe](javascript:alert%281%29) and [safe](https://example.com).\n\n<img src=x onerror=alert(1)>\n\n![picture](https://example.com/image.png)\n\n| a | b |\n| - | - |\n| 1 | 2 |'});
  const rendered=renderMarkdown(parsed.events);
  assert.equal(rendered.querySelector('h1').textContent,'Heading'); assert.equal(rendered.querySelector('strong').textContent,'Bold');
  assert.equal(rendered.querySelectorAll('script,img').length,0); assert.equal(rendered.querySelectorAll('[onerror]').length,0);
  assert(![...rendered.querySelectorAll('a[href]')].some(a=>a.href.startsWith('javascript:'))); assert(rendered.querySelector('table'));
  report('MD4C renders headings, emphasis and tables; raw HTML stays text and unsafe links are inactive');
  markdownSession.stop();

  status.textContent = 'Checking failure transcripts and limits';
  fixture(recovered,s=>{s.cells=[makeCell('code','out_1 = {\n    dbg "before failure"\n    crash "boom"\n    0\n}')];});
  result=await recovered.run(); assert.notEqual(result.status,'ok'); assert.deepEqual(result.evaluation.values,[]);
  assert(result.evaluation.events.some(e=>e.kind==='dbg'&&e.message==='"before failure"'&&e.cell===0));
  report('evaluation failures retain attributed debug messages without publishing partial values');
  fixture(recovered,s=>{s.cells=[makeCell('code','out_1 = {\n    var $n = 0\n    while $n < 1100 {\n        dbg $n\n        $n = $n + 1\n    }\n    $n\n}')];});
  result=await recovered.run(); assert.equal(result.status,'ok'); assert(result.evaluation.events.some(e=>e.kind==='truncated'));
  assert(result.evaluation.events.length<=1001); assert.equal(result.evaluation.values[0].text,'1100.0');
  report('debug transcripts are bounded and truncation is explicit');

  status.textContent = 'Checking Stop during nontermination';
  fixture(recovered,s=>{s.cells=[makeCell('code','out_1 : U64\nout_1 = {\n    var $n = 0\n    while True {\n        $n = $n + 1\n    }\n    $n\n}')];});
  let finished=false; const infinite=recovered.run().finally(()=>{finished=true;});
  await sleep(800); assert(!finished,'The nontermination fixture finished before Stop'); recovered.stop(); await infinite;
  assert.equal(recovered.result,null); assert.equal(recovered.state.autoRun,false);
  recovered.editCell(0,'1 + 1'); result=await recovered.run(); assert.equal(result.status,'ok'); assert.equal(result.evaluation.values[0].text,'2.0');
  report('Stop interrupts actual nontermination, pauses automatic execution and restarts cleanly');

  await recovered.persist(); recovered.dispose(); store.close();
  await new Promise((resolve,reject)=>{const r=indexedDB.deleteDatabase(name);r.onsuccess=resolve;r.onerror=()=>reject(r.error);});
  status.textContent='PASS — Roclet revision, persistence, editing, rendering, failure and cancellation contracts';
  document.documentElement.dataset.result='pass';
} catch(error) {
  status.textContent='FAIL'; log.textContent += error.stack??error.message; document.documentElement.dataset.result='fail';
} finally { notebook?.dispose(); recovered?.dispose(); markdownSession?.stop(); store?.close(); }
function fixture(notebook, prepare) {
  const draft=structuredClone(notebook.state);
  prepare(draft);
  notebook.replaceCells(draft.cells,draft.preamble);
}
