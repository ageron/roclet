// Paired comparison against the JavaScript editor at the PR merge base.
// Build the site first. Run node tools/compare-editor.mjs [pairs] with
// CHROME_PATH set as for tools/test-browser.mjs. No checkout is modified.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const baseline = '8476cc56ea48b160e9b98fbcab7f3e1998a81532';
const median = values => {
  const sorted = values.toSorted((a,b) => a-b), middle = Math.floor(sorted.length/2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
};

// This function runs in Chrome in each fresh profile.
async function measure() {
  const [{workbench},{editorFor},{CellSelection,insertionIndex},{moveVertical},{EditorState,EditorSelection}] =
    await Promise.all(['./edit.mjs','./cell-editor.mjs','./edit-cells.mjs','./editor-navigation.mjs','@codemirror/state'].map(name => import(name)));
  const resources = performance.getEntriesByType('resource');
  const compiler = resources.filter(r => r.name.endsWith('/artifacts/roclet.wasm'));
  if (compiler.length !== 1) throw Error('Expected a single compiler download');
  const notebook = workbench().active.notebook;
  const view = editorFor(document.querySelector('#notebook .cm-content')).view;
  const samples = {ready:[window.editorReady], type:[], saved:[], undoRedo:[]};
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
    await notebook.saveChain;
    const saved = performance.now();
    expected += char;
    check(notebook.state.cells[0].source === expected, 'lost typed character');
    if (expected.length > 7) {
      samples.type.push(typed-start);
      samples.saved.push(saved-start);
    }
  }
  for (let i=0; i<13; i++) {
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
  return {samples, browser:navigator.userAgent, compilerBytes:compiler[0].decodedBodySize,
    revision:record.revision, source:record.cells[0].source,
    wasm:resources.some(r => r.name.endsWith('/editor.wasm'))};
}

export default async function scenario({send,evaluate,base}) {
  await send('Page.addScriptToEvaluateOnNewDocument', {source:`
    new MutationObserver((_,observer) => {
      if(document.documentElement?.dataset.ready === 'true') {
        window.editorReady = performance.now();
        observer.disconnect();
      }
    }).observe(document,{attributes:true,subtree:true,attributeFilter:['data-ready']});
  `});
  await send('Page.navigate',{url:new URL('web/edit.html?new=1',base).href});
  for (let i=0; i<600; i++) {
    await new Promise(resolve => setTimeout(resolve,25));
    if (await evaluate('!!window.editorReady').catch(()=>false)) return evaluate('('+measure.toString()+')()');
  }
  throw Error('Editor did not start');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pairs = Number(process.argv[2] ?? 6);
  assert(Number.isSafeInteger(pairs) && pairs>0);
  const root = resolve(import.meta.dirname,'..');
  const js = mkdtempSync(join(tmpdir(),'roclet-js-'));
  const sessions = [];
  try {
    const archive = execFileSync('git',['archive',baseline,':(glob)web/*.mjs','web/edit.html'],{cwd:root,maxBuffer:8*1024*1024});
    execFileSync('tar',['-xf','-','-C',js],{input:archive});
    for (let i=0; i<pairs; i++) {
      const pair = {};
      for (const arm of i%2 ? ['roc','js'] : ['js','roc']) {
        const args = ['tools/browser-check.mjs','--page','about:blank','--scenario',fileURLToPath(import.meta.url)];
        if (arm==='js') args.push('--editor-root',js);
        const {samples,wasm,...identity} = JSON.parse(execFileSync(process.execPath,args,{cwd:root,encoding:'utf8'}));
        assert.equal(wasm,arm==='roc');
        pair[arm] = {identity,ms:Object.fromEntries(Object.entries(samples).map(([name,t]) => [name,median(t)]))};
      }
      assert.deepEqual(pair.js.identity,pair.roc.identity);
      sessions.push(pair);
    }
  } finally { rmSync(js,{recursive:true,force:true}); }
  const results = {};
  for (const metric of Object.keys(sessions[0].js.ms)) {
    const [jsMs,rocMs] = ['js','roc'].map(arm => median(sessions.map(pair => pair[arm].ms[metric])));
    results[metric] = {jsMs,rocMs,ratio:rocMs/jsMs};
  }
  const head = execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  const dirty = !!execFileSync('git',['status','--porcelain','--','site','web'],{cwd:root,encoding:'utf8'});
  console.log(JSON.stringify({baseline,head,dirty,pairs,results,sessions},null,2));
}
