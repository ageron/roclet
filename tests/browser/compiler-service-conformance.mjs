import {assert} from '../harness.mjs';
import {DocumentSession} from '../../web/compiler/document-session.mjs';
import {inputModule} from '../../web/notebook/input-values.mjs';
import {sha256} from '../../web/storage/offline-cache.mjs';

const options = new URLSearchParams(location.search);
const single = options.get('compiler') === 'single';
const report = text => document.querySelector('#log').textContent += text + '\n';
const sessions = new Set();
let bytes;
function open(WorkerType) {
  const doc = new DocumentSession(bytes,WorkerType);
  sessions.add(doc);
  return doc;
}
function close(doc) {
  doc.stop();
  assert(!doc.pending && !doc.queued && !doc.worker && !doc.files?.size && !doc.memoryBytes);
  sessions.delete(doc);
}
const evaluate = (source,files=[]) => ({
  operation:'document', action:'evaluate', format:'roc', source, files,
  compact:true, isolateErrors:true, reactivity:{},
});
const outputs = result => result.evaluation.values.map(value => value.text);
const pair = (x,y) => evaluate(`# %% id=a\nout_a = ${x}\n# %% id=b\nout_b = ${y}`);
const imported = n => evaluate('import Fresh\nout_value = Fresh.value', [
  {path:'/workspace/Fresh.roc',source:`Fresh := [].{ value : U64\nvalue = ${n} }`},
]);
const slider = width => ({
  ...evaluate(`# %% id=slider
import Fresh
import Input
width = Input.slider({ key: "width", label: "Width", min: 0, max: 100, step: 1, default: 5 })
out_width = width.value
# %% id=module
out_value = Fresh.value`,imported(42).files),
  modules:[inputModule({width})],
});
const archive = 'FPCEjLpsoY5fJ6nDBCeJQ1s6aMTQjMWUYAVQu6QdNuzr.tar.zst';
const packageURL = (prefix='') => new URL('../artifacts/'+prefix+archive,document.baseURI).href;
const packaged = url => evaluate(`app [] { geom: "${url}" }\n# %% id=package\nimport geom.Geometry\nout_answer = Geometry.answer`);
const round = ms => Math.round(ms*100)/100;
const elapsed = start => round(performance.now()-start);

async function compare(rounds) {
  const docs = [open(),open()];
  // Historical editor adapters report capacity only in the worker result.
  const legacy = options.has('measure') && options.has('base');
  const slots = legacy ? [] : [...new Set(docs.map(doc=>doc.slot))];
  if (!legacy) assert.equal(slots.length,single?1:2);
  const lastCapacity = new Map();
  const capacity = () => docs.reduce((sum,doc)=>sum+(doc.worker ? (doc.memoryBytes??lastCapacity.get(doc)) : 0),0);
  const samples = [];
  async function measure(doc,request,settings) {
    const answer = await doc.request(request,settings);
    lastCapacity.set(doc,answer.transportMetrics.memoryBytes);
    return answer;
  }
  async function run(panel, value) {
    const start = performance.now();
    const cold = !docs[panel].worker;
    let dispatch;
    const answer = await measure(docs[panel],panel ? imported(value) : slider(value),{revision:1,queue:panel===0,onDispatch:()=>{dispatch=elapsed(start);}});
    const roundTripMs = elapsed(start);
    assert.equal(answer.status,'ok');
    assert.deepEqual(outputs(answer),panel ? [String(value)] : [String(value),'42']);
    const {fresh=+cold,switched=0,queueMs=dispatch,memoryBytes,requestBytes,responseBytes,fileBytes} = answer.transportMetrics;
    if (!panel && !fresh) assert.equal(fileBytes,0);
    samples.push({panel,value,roundTripMs,workerMs:round(answer.workerMs),queueMs:round(queueMs),
      fresh,switched,memoryBytes,requestBytes,responseBytes,fileBytes});
  }
  // Each notebook has its own immutable version of the same imported path.
  // Race a slider stream with manual evaluations, alternating dispatch order.
  for (let i=0;i<=rounds;i++) {
    const first = i%2;
    await Promise.all([run(first,1000*first+i),run(1-first,1000*(1-first)+i)]);
    for (const sample of samples.slice(-2)) sample.combinedBytes = capacity();
  }
  const warm = capacity();
  const binary = new Uint8Array(16*1024*1024);
  const blob = new Blob([binary]);
  const attachment = {path:'/workspace/data/raw.bin',blob,sha256:await sha256(binary)};
  for (const doc of docs) {
    const request = {...pair(5,10),files:[attachment]};
    const first = await measure(doc,request), second = await measure(doc,request);
    assert.deepEqual(outputs(first),['5.0','10.0']);
    assert.deepEqual(outputs(second),outputs(first));
    assert.equal(first.transportMetrics.fileBytes,binary.length);
    assert.equal(second.transportMetrics.fileBytes,0);
  }
  const mounted = capacity();
  for (const doc of docs) assert.deepEqual(outputs(await measure(doc,pair(6,10))),['6.0','10.0']);
  const removed = capacity();
  const switches = slots.reduce((n,slot)=>n+slot.switches,0);
  for (const doc of docs) close(doc);
  for (const slot of slots) assert.deepEqual(slot.handles,{resident:0,running:0,waiting:0});
  const imports = [];
  for (let i=0;i<3;i++) {
    const doc = open(), start = performance.now();
    const result = await doc.request(packaged(packageURL()));
    imports.push({ms:elapsed(start),memoryBytes:result.transportMetrics.memoryBytes});
    assert.deepEqual(outputs(result),['42.0']);
    close(doc);
    if (!legacy) assert.deepEqual(doc.slot.handles,{resident:0,running:0,waiting:0});
  }
  // Give the external process sampler time to observe a closed workspace.
  const closedAt = Date.now();
  if (options.has('measure')) await new Promise(resolve=>setTimeout(resolve,1000));
  return {closedAt,mode:legacy?options.get('base'):single?'single':'panels',samples,switches,imports,
    capacity:{warm,mounted,removed,closed:capacity()},handles:slots.map(slot=>slot.handles)};
}

function visible({status,model,evaluation}) {
  // Execution counts and reuse flags differ by design on a cold worker.
  const entries = xs => xs?.map(({reused,...fields})=>fields);
  return {status,diagnostics:model.diagnostics,events:entries(evaluation.events),tests:entries(evaluation.tests),
    values:entries(evaluation.values),errors:evaluation.root_errors,reports:evaluation.diagnostics};
}

async function replay() {
  const requests = [pair(5,10),pair(6,10),pair(6,11),
    evaluate('# %% id=b\nout_b = 11\n# %% id=a\nout_a = 6'),
    evaluate('# %% id=a\nout_a = 6'),evaluate('# %% id=a\nout_a = missing_name'),
    evaluate('out_a = 6\nexpect out_a == 6'),imported(7),imported(8)];
  const doc = open(), answers = [];
  for (const request of requests) answers.push(await doc.request(request,{revision:1}));
  assert.deepEqual(outputs(answers[2]),['6.0','11.0']);
  assert(answers[2].evaluation.values[0].reused,'The skipped result must supply a reused root');
  assert.deepEqual(outputs(answers[4]),['6.0']);
  assert(answers[5].model.diagnostics.length>0);
  assert.deepEqual(outputs(answers.at(-1)),['8']);
  close(doc);
  for (const [i,request] of requests.entries()) {
    const cold = open();
    assert.deepEqual(visible(answers[i]),visible(await cold.request(request)));
    close(cold);
  }
  report('PASS skipped publication, order, removals, diagnostics, expectations and same-revision module changes match cold results');
}

// Wrap the real compiler exports in this worker only. Each failure occurs
// *after* Wasm has already modified its filesystem.
async function faults() {
  const workerUrl = new URL('./compiler/format-worker.mjs',document.baseURI);
  const source = `
    import ${JSON.stringify(workerUrl)};
    const instantiate = WebAssembly.instantiate, receive = onmessage;
    let failAt, original, trap, reject;
    const send = postMessage;
    globalThis.postMessage = data => send(original ? {...data,ticket:original} : data);
    WebAssembly.instantiate = async (...args) => {
      const instance = await instantiate(...args);
      if (!instance.exports?.roclet_file_put) return instance;
      const exports = {...instance.exports};
      const mounts = ['roclet_file_drop','roclet_file_put'];
      for (const name of [...mounts,'roclet_cache_import','roclet_cache_take_updates','roclet_package_install']) {
        exports[name]=(...args)=>{
          const ok = instance.exports[name](...args);
          if (name === trap || (mounts.includes(name) && --failAt === 0))
            throw new WebAssembly.RuntimeError('interrupted '+name);
          return name === reject ? 0 : ok;
        };
      }
      return {exports};
    };
    onmessage = event => {
      if (event.data.silent) return;
      ({failAt,trap,reject} = event.data);
      if (event.data.wrongBase) {
        original = {...event.data.ticket};
        event.data.ticket.base++;
      }
      return receive(event);
    };
  `;
  const blob = URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
  let fault;
  class FaultWorker extends Worker {
    constructor() { super(blob,{type:'module'}); }
    postMessage(data,transfer) { super.postMessage({...data,...fault},transfer); }
  }
  try {
    const doc = open(FaultWorker);
    const path = '/workspace/test.bin';
    const blob = new Blob(['a']);
    const digest = await sha256(await blob.arrayBuffer());
    const read = file => doc.request(evaluate('out_value = 1',[{path,blob:file,sha256:digest}]));
    assert.equal((await read(blob)).transportMetrics.fileBytes,1);
    assert.equal((await read(new Blob(['a']))).transportMetrics.fileBytes,0);
    await assert.rejects(read(new Blob(['b'])),/Attachment hash mismatch/);
    assert(!doc.worker);
    await assert.rejects(read(new Blob(['c'])),/Attachment hash mismatch/);
    assert(!doc.worker);
    report('PASS replacement handles with the same digest are checked before reuse and on fresh mount');
    const before = evaluate('out_value = 1',[{path:'/workspace/drop.txt',source:'drop'}]);
    const after = imported(8);
    after.files.push({path:'/workspace/added.txt',source:'added'});
    for (let failAt=1;failAt<=3;failAt++) {
      await doc.request(before);
      fault = {failAt};
      await assert.rejects(doc.request(after),/interrupted roclet_file_/);
      assert(!doc.worker && !doc.files);
      fault = null;
      const fresh = await doc.request(after);
      assert.equal(fresh.transportMetrics.fresh,1);
      assert.deepEqual(outputs(fresh),['8']);
    }
    fault = {trap:'roclet_cache_take_updates'};
    await assert.rejects(doc.request(after),{message:'interrupted roclet_cache_take_updates',compilerLost:true});
    assert(!doc.worker && !doc.files);
    fault = {reject:'roclet_cache_import'};
    await assert.rejects(doc.request(after),{message:'Cannot restore compiler cache. Run again to rebuild it.',compilerLost:true});
    assert(!doc.worker && !doc.files);
    fault = {trap:'roclet_package_install'};
    await assert.rejects(doc.request(packaged(packageURL())),{message:'interrupted roclet_package_install',compilerLost:true});
    assert(!doc.worker && !doc.files);
    fault = {wrongBase:true};
    await assert.rejects(doc.request(after),/workspace base mismatch/);
    assert(!doc.worker && !doc.files);
    fault = {silent:true};
    await assert.rejects(doc.request(after,{timeout:20}),{name:'TimeoutError',compilerLost:true});
    assert(!doc.worker);
    fault = null;
    assert.deepEqual(outputs(await doc.request(after)),['8']);
    close(doc);
  } finally { URL.revokeObjectURL(blob); }
  report('PASS failed drop, both failed puts, cache import/export, package install, wrong patch base and timeout discard the heap before explicit recovery');
}

async function continuations() {
  const left = open(), right = open();
  const request = packaged(packageURL('missing-'+crypto.randomUUID()+'/'));
  const bytes = new Uint8Array(await fetch(packageURL()).then(r=>r.arrayBuffer()));
  const start = () => {
    const choice = Promise.withResolvers(), prompt = Promise.withResolvers();
    const job = left.request(request,{loadPackage:details=>{prompt.resolve(details);return choice.promise;}});
    return {choice,prompt:Promise.race([prompt.promise,job.then(()=>{throw Error('Missing prompt');})]),job};
  };
  const cancelled = start(), details = await cancelled.prompt;
  const rejection = assert.rejects(cancelled.job,{name:'AbortError'});
  left.stop();
  await rejection;
  assert(details.signal.aborted);
  const resumed = start(), current = await resumed.prompt;
  assert.notEqual(current.token,details.token);
  cancelled.choice.resolve(bytes);
  assert.deepEqual(outputs(await right.request(pair(7,11))),['7.0','11.0']);
  assert(left.waiting && !current.signal.aborted);
  assert.equal(!left.worker,single);
  resumed.choice.resolve(bytes);
  assert.deepEqual(outputs(await resumed.job),['42.0']);
  assert(current.signal.aborted && bytes.length>0);
  left.stop(); // The existing compiler already has this content hash mounted.
  const rejected = packaged(packageURL('retry-'+crypto.randomUUID()+'/'));
  let prompts = 0;
  const answer = await left.request(rejected,{loadPackage:details=>{
    if (++prompts === 1) return Uint8Array.of(0);
    assert.equal(prompts,2);
    assert(details.retry && details.discard && !left.worker);
    return bytes;
  }});
  assert.equal(prompts,2);
  assert.equal(answer.transportMetrics.fresh,1);
  assert.deepEqual(outputs(answer),['42.0']);
  close(left); close(right);
  report('PASS rejected bundle retires the compiler and a corrected archive resumes the same job');
  report('PASS cancelled and late package choices, second panel operation while prompting, verified continuation after admission');
}

async function pressure() {
  const doc = open(), other = open();
  const first = doc.request(slider(1),{queue:true});
  const manual = other.request(imported(999));
  const rejected = [];
  for (let i=2;i<32;i++) rejected.push(assert.rejects(doc.request(slider(i),{queue:true}),{name:'AbortError'}));
  const newest = doc.request(slider(32),{queue:true});
  await Promise.all(rejected);
  await first.catch(error=>assert.equal(error.name,'AbortError'));
  assert.deepEqual(outputs(await manual),['999']);
  assert.deepEqual(outputs(await newest),['32','42']);
  close(other);
  const worker = doc.worker;
  await doc.request(pair(3,2),{generation:2});
  assert.notEqual(doc.worker,worker);
  close(doc);
  report('PASS newest automatic input wins and a new generation replaces the worker');
}

try {
  bytes = await fetch('../artifacts/roclet.wasm').then(r=>r.arrayBuffer());
  const manifest = await fetch('../artifacts/manifest.json').then(r=>r.json());
  const rounds = Number(options.get('measure') ?? 4);
  assert(Number.isInteger(rounds) && rounds>0 && rounds<=100);
  const summary = await compare(rounds);
  assert.equal(await sha256(bytes),manifest.artifacts['roclet.wasm'].sha256);
  Object.assign(summary,{compiler:manifest.artifacts['roclet.wasm'].sha256,buildMode:manifest.wasmOptimize,browser:navigator.userAgent});
  document.documentElement.dataset.summary = JSON.stringify(summary);
  report('PASS alternating evaluations, aggregate capacity, unchanged 16 MiB attachments, package restore and disposal');
  if (!options.has('measure')) {
    await replay();
    await faults();
    await continuations();
    await pressure();
  }
  document.querySelector('#status').textContent = 'PASS compiler service '+summary.mode;
  document.documentElement.dataset.result = 'pass';
} catch (error) {
  document.querySelector('#status').textContent = 'FAIL';
  report(error.stack ?? String(error));
  document.documentElement.dataset.result = 'fail';
} finally { for (const doc of sessions) close(doc); }
