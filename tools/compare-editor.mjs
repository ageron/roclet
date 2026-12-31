// Paired comparison against the JavaScript editor at the PR merge base.
// Build the site first. Run node tools/compare-editor.mjs [pairs] with
// CHROME_PATH set as for tools/test-browser.mjs. No checkout is modified.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,rmSync,writeFileSync,readdirSync,mkdirSync} from 'node:fs';
import {cpus,release,totalmem,tmpdir} from 'node:os';
import {join,resolve,dirname,delimiter} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {baseline,checkpoint,webModules} from './comparison-refs.mjs';

const median = values => {
  const sorted = values.toSorted((a,b) => a-b), middle = Math.floor(sorted.length/2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
};

// This function runs in Chrome in each fresh profile.
async function measure(cellEditor,editCells,navigation) {
  const [{workbench},{editorFor},{CellSelection,insertionIndex},{moveVertical},{EditorState,EditorSelection}] =
    await Promise.all(['./edit.mjs',cellEditor,editCells,navigation,'@codemirror/state'].map(name => import(name)));
  const resources = performance.getEntriesByType('resource');
  const compiler = resources.filter(r => r.name.endsWith('/artifacts/roclet.wasm'));
  if (compiler.length !== 1) throw Error('Expected a single compiler download');
  const notebook = workbench().active.notebook;
  const view = editorFor(document.querySelector('#notebook .cm-content')).view;
  const samples = {ready:[window.editorReady], type:[], saved:[], paint:[], undoRedo:[]};
  const afterPaint = () => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const check = (ok, label) => { if (!ok) throw Error(label); };
  notebook.setAuto(false);
  await notebook.saveChain;
  view.focus();
  let expected = '';
  // Drive real CodeMirror transactions and wait for actual IndexedDB commits.
  for (const char of 'out_1 = 12345678901234567890123456789') {
    const start = performance.now();
    view.dispatch({changes:{from:view.state.doc.length,insert:char},userEvent:'input.type'});
    const typed = performance.now();
    // This benchmark asks for durability on every key. An already resolved
    // saveChain is not evidence of a commit when typing is coalesced.
    notebook.flushEdits?.();
    await notebook.saveChain;
    const saved = performance.now();
    expected += char;
    check(notebook.state.cells[0].source === expected, 'lost typed character');
    if (expected.length > 7) {
      samples.type.push(typed-start);
      samples.saved.push(saved-start);
      await afterPaint();
      samples.paint.push(performance.now()-start);
    }
  }
  for (let i=0; i<23; i++) {
    const start = performance.now();
    notebook.undo();
    const undone = view.state.doc.toString();
    notebook.undo(true);
    const end = performance.now();
    await notebook.saveChain;
    check(undone === '' && view.state.doc.toString() === expected, 'undo/redo mismatch');
    if (i>=3) samples.undoRedo.push(end-start);
  }
  notebook.cancelPending();
  const record = await notebook.store.get(notebook.state.id);
  check(record.cells[0].source === expected && record.revision === notebook.state.revision, 'stale saved revision');

  // Warm each adapter and amortize Chrome's clock resolution over a batch.
  function batch(name, count, run, verify) {
    const times = samples[name] = [];
    for (let pass=0; pass<11; pass++) {
      const start = performance.now();
      for (let i=0; i<count; i++) run(i);
      const elapsed = performance.now()-start;
      verify();
      if (pass>=4) times.push(elapsed/count);
    }
  }
  const keys = Array.from({length:500},(_,i) => 'cell-'+i);
  const selection = new CellSelection();
  selection.reconcile(keys);
  batch('select500', 2000, i => selection.select(keys[i%500]),
    () => check(selection.selected.join() === 'cell-499', 'wrong selection'));
  // Include the cost of preparing keys for selection after a repaint.
  batch('reconcile500', 300, () => selection.reconcile(keys),
    () => check(selection.selected.join() === 'cell-499', 'lost selection'));
  const reversed = keys.toReversed();
  batch('changedKeys500', 300, i => selection.reconcile(i%2 ? keys : reversed),
    () => check(selection.selected.join() === 'cell-499', 'lost selection after reorder'));
  const cells = keys.map((key,i) => ({key,kind:i%2 ? 'code' : 'generated'}));
  for (let i=0; i<=250; i++) {
    check(insertionIndex(cells,i) === Math.min(500,2*i+1), 'incorrect insertion index');
  }
  let total = 0;
  batch('insert500', 1000, i => {total += insertionIndex(cells,i%250);}, () => {
    check(total === 250000,'wrong insertion position');
    total = 0;
  });

  // Both adapters use the same CodeMirror classes. Only viewport geometry is
  // simulated so the target stays offscreen through the measurement pass.
  for (const n of [1,32,128,512]) {
    const selection = EditorSelection.create(Array.from({length:n},(_,i) =>
      EditorSelection.cursor(i,0,undefined,18+(n+i)*8)),n>>1);
    const state = EditorState.create({doc:'x'.repeat(n)+'\n'+'y'.repeat(2*n),selection,
      extensions:[EditorState.allowMultipleSelections.of(true)]});
    const probe = {
      state, hasFocus:true, composing:false, lineWrapping:false, defaultLineHeight:20,
      defaultCharacterWidth:8, viewport:{from:0,to:n}, scrollDOM:{clientHeight:220},
      dom:{closest:()=>null,ownerDocument:{defaultView:{innerHeight:640}}},
      contentDOM:{getBoundingClientRect:()=>({left:0})}, coordsAtPos:()=>null,
      dispatch(spec) { this.state = this.state.update(spec).state; },
      requestMeasure(measure) { measure.write(measure.read()); },
    };
    batch('move'+n, Math.max(1,Math.floor(1600/n)), () => {
      probe.state = state;
      moveVertical(probe,true,'edge',false);
    }, () => {
      const result = probe.state.selection;
      check(result.mainIndex === n>>1 && result.ranges.length === n &&
        result.ranges.every((r,i) => r.head === 2*n+1+i && r.empty), 'cursor mismatch');
    });
  }
  const transfer=resources.concat(performance.getEntriesByType('navigation')).reduce((total,r)=>total+r.transferSize,0);
  const recovery = {id:record.id,url:location.href};
  return {samples, recovery, transfer, browser:navigator.userAgent, compilerBytes:compiler[0].decodedBodySize,
    revision:record.revision,
    wasm:resources.some(r => r.name.endsWith('/editor.wasm'))};
}

// Measure scrolling and chart interaction after the saved notebook has
// reopened. Keep the independent output so every run checks result reuse.
async function interactions(cellEditor) {
  const {workbench} = await import('./edit.mjs');
  const {editorFor} = await import(cellEditor);
  const notebook = workbench().active.notebook;
  const scroll=[], chart=[], evaluation=[], worker=[];
  const rendered = () => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const view = editorFor(document.querySelector('#notebook .cm-content')).view;
  view.dispatch({changes:{from:0,to:view.state.doc.length,insert:'# long line\n'.repeat(500)}});
  notebook.flushEdits?.();
  await notebook.saveChain;
  notebook.cancelPending();
  await rendered();
  for(let i=0;i<20;i++) {
    const start=performance.now();
    view.scrollDOM.scrollTop = i%2 ? 0 : view.scrollDOM.scrollHeight;
    await rendered();
    if (!i && !view.scrollDOM.scrollTop) throw Error('Editor did not scroll');
    scroll.push(performance.now()-start);
  }
  const source='import Display\nimport Input\n# %%\ncontrol = Input.slider({key: "frequency", label: "Frequency", min: 1, max: 10, step: 1, default: 1})\nfrequency = control.value\nout_control = control.display\n# %%\nout_wave = Display.plotly(frequency.to_str(), "{\\"data\\":[{\\"x\\":[0,1],\\"y\\":[0,${frequency.to_str()}]}],\\"layout\\":{}}")\n# %%\nout_independent = 42';
  await notebook.open(source,'Wave.roc');
  notebook.setAuto(false);
  const first=await notebook.run();
  const frame=document.querySelector('.display-plotly');
  if (!frame || first?.status!=='ok') throw Error('Chart failed to open: '+notebook.status);
  for(let i=0;i<22;i++) {
    const value=(i+1)%10+1;
    notebook.setInputValue('frequency',value);
    const result=await notebook.run(undefined,{automatic:true});
    const wave=result?.evaluation?.values.find(v=>v.root==='out_wave');
    if (Number(wave?.text)!==value || !result.evaluation.values.find(v=>v.root==='out_independent')?.reused ||
        frame!==document.querySelector('.display-plotly')) throw Error('Incorrect chart update');
    if (i>=2) {
      const t=result.interaction;
      chart.push(t.drawnAt-t.receivedAt);
      evaluation.push(t.workerCompletedAt-t.dispatchedAt);
      worker.push(result.workerMs);
    }
  }
  return {scroll,chart,evaluation,worker};
}

export default async function scenario({send,evaluate,base,flatEditor}) {
  // Reuse the page's exact module URLs so the probe sees its CodeMirror instances.
  const modules=flatEditor
    ? ['./cell-editor.mjs','./edit-cells.mjs','./editor-navigation.mjs']
    : ['./editor/cell-editor.mjs','./notebook/edit-cells.mjs','./editor/editor-navigation.mjs'];
  await send('Page.addScriptToEvaluateOnNewDocument', {source:`
    new MutationObserver((_,observer) => {
      if(document.documentElement?.dataset.ready === 'true') {
        window.editorReady = performance.now();
        observer.disconnect();
      }
    }).observe(document,{attributes:true,subtree:true,attributeFilter:['data-ready']});
  `});
  async function navigate(url,condition) {
    // Wait for the new document even on a same-URL reload.
    await evaluate('window.previousPage=true');
    await send('Page.navigate',{url:new URL(url,base).href});
    for(let i=0;i<1200;i++) {
      await new Promise(resolve=>setTimeout(resolve,25));
      if(await evaluate('!window.previousPage && ('+condition+')').catch(()=>false)) return;
    }
    throw Error('Page did not become ready: '+url);
  }
  const bytes=()=>evaluate("['navigation','resource'].flatMap(type=>performance.getEntriesByType(type)).reduce((sum,r)=>sum+r.transferSize,0)");
  await navigate('web/edit.html?new=1','window.editorReady');
  const measured=await evaluate('('+measure.toString()+')(...'+JSON.stringify(modules)+')');
  const {recovery,...data}=measured;
  await navigate(recovery.url,'window.editorReady');
  data.samples.recovery=[await evaluate('window.editorReady')];
  data.transfer={editorCold:data.transfer,editorWarm:await bytes()};
  if (!await evaluate(`import('./edit.mjs').then(({workbench})=>workbench().active.notebook.state.id===${JSON.stringify(recovery.id)})`))
    throw Error('Recovered a different notebook');
  Object.assign(data.samples,await evaluate('('+interactions.toString()+')('+JSON.stringify(modules[0])+')'));
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    new MutationObserver((_,observer)=>{
      if (document.querySelector('#recents a')) {
        window.homeReady=performance.now();
        observer.disconnect();
      }
    }).observe(document,{childList:true,subtree:true});
  `});
  // Keep the same IndexedDB recents, discard HTTP responses shared with Studio.
  await send('Network.clearBrowserCache');
  for(const metric of ['homeCold','homeWarm']) {
    await navigate('index.html','window.homeReady');
    data.samples[metric]=[await evaluate('window.homeReady')];
    data.transfer[metric]=await bytes();
  }
  return data;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pairs = Number(process.argv[2] ?? 6);
  assert(Number.isSafeInteger(pairs) && pairs>0);
  const root = resolve(import.meta.dirname,'..');
  const js = mkdtempSync(join(tmpdir(),'roclet-js-'));
  const sessions = [];
  const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
  const compiler=JSON.parse(readFileSync(join(root,'artifacts/manifest.json')));
  const compilerSHA=digest(join(root,'artifacts/roclet.wasm'));
  assert.equal(compilerSHA,compiler.artifacts['roclet.wasm'].sha256);
  const builds={compilerSHA,optimize:compiler.wasmOptimize};
  const arms = ['js','previous','roc'];
  const dirs = {js,previous:join(js,'previous')};
  try {
    for (const [arm,ref] of [['js',baseline],['previous',checkpoint]]) {
      mkdirSync(dirs[arm],{recursive:true});
      const archive = execFileSync('git',['archive',ref,...(arm==='js'?['index.html']:['site']),...webModules,'web/edit.html'],{cwd:root,maxBuffer:8*1024*1024});
      execFileSync('tar',['-xf','-','-C',dirs[arm]],{input:archive});
    }
    // The platform ABI is shared. Compile both historical Roc entry points
    // with the CLI that built this checkout and the original host source.
    const previous = dirs.previous;
    const host = join(previous,'site/platform/targets/wasm32');
    mkdirSync(host,{recursive:true});
    execFileSync('zig',['build-obj','site/platform/host.zig','-target','wasm32-freestanding','-Osmall','-fPIC','-ffunction-sections','-fdata-sections','-femit-bin='+join(host,'host.wasm')],{cwd:previous});
    const roc = process.env.ROCLET_ROC || 'roc';
    const env = {...process.env};
    if(process.env.ROCLET_ROC) env.PATH = dirname(roc) + delimiter + env.PATH;
    function build(args,cwd) {
      try { execFileSync(roc,args,{cwd,env,stdio:['ignore','ignore','inherit']}); }
      catch (error) {
        // Same warning-only exit as runSiteCompiler in tools/build-tool.zig.
        if (error.status!==2) throw error;
      }
    }
    for(const [source,output,extra] of [['notebook','editor',['--wasm-stack-size=1048576']],['studio-main','studio',[]]]) {
      build(['build','--target=wasm32','--opt=size',...extra,'site/'+source+'.roc','--output=web/'+output+'.wasm'],previous);
    }
    build(['signals.roc','build'],join(previous,'site'));
    const [id]=readdirSync(join(previous,'site/dist/assets'));
    writeFileSync(join(previous,'web/signals.mjs'),`export {mountRocEngineApp} from '../assets/${id}/runtime.mjs';\n`);
    for(const [name,dir] of Object.entries({previous,roc:root})) {
      const assetsDir=join(dir,'site/dist/assets');
      builds[name]={editor:digest(join(dir,'web/editor.wasm')),studio:digest(join(dir,'web/studio.wasm')),
        home:name==='previous'?readdirSync(assetsDir):digest(join(dir,'web/home.wasm'))};
    }
    for (let i=0; i<pairs; i++) {
      const pair = {};
      // Rotate the middle arm as well as reversing the order.
      const offset = Math.floor(i/2)%3, order = arms.slice(offset).concat(arms.slice(0,offset));
      for (const arm of i%2 ? order.reverse() : order) {
        const args = ['tools/browser-check.mjs','--cache-pages','--editor-home','--page','about:blank','--scenario',fileURLToPath(import.meta.url)];
        if (arm!=='roc') args.push('--editor-root',dirs[arm]);
        if (arm==='previous') args.push('--editor-assets');
        const {samples,wasm,transfer,...identity} = JSON.parse(execFileSync(process.execPath,args,{cwd:root,encoding:'utf8'}));
        assert.equal(wasm,arm!=='js');
        pair[arm] = {identity,transfer,samples,ms:Object.fromEntries(Object.entries(samples).map(([name,t]) => [name,median(t)]))};
      }
      assert.deepEqual(pair.js.identity,pair.roc.identity);
      assert.deepEqual(pair.previous.identity,pair.roc.identity);
      sessions.push(pair);
    }
  } finally { rmSync(js,{recursive:true,force:true}); }
  const results = {};
  for (const metric of Object.keys(sessions[0].js.ms)) {
    const [jsMs,rocMs] = ['js','roc'].map(arm => median(sessions.map(pair => pair[arm].ms[metric])));
    const percentiles = Object.fromEntries(arms.map(arm=>{
      const values = sessions.flatMap(pair=>pair[arm].samples[metric]).sort((a,b)=>a-b);
      return [arm,{n:values.length,p50:median(values),p95:values[Math.ceil(values.length*.95)-1]}];
    }));
    results[metric] = {jsMs,rocMs,ratio:rocMs/jsMs,percentiles};
  }
  const head = execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  const dirty = !!execFileSync('git',['status','--porcelain','--','site','web'],{cwd:root,encoding:'utf8'});
  console.log(JSON.stringify({baseline,checkpoint,head,dirty,builds,host:[release(),cpus()[0].model,totalmem()],pairs,results,sessions},null,2));
}
