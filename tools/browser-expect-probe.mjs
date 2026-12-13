// Real compiler assertions, reactive planning and notebook presentation in Chrome.
(async()=>{
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const assert=(ok,message)=>{if(!ok)throw Error(message);};
  const until=async predicate=>{for(let i=0;i<1200;i++){if(predicate())return;await pause(100);}throw Error('Timed out waiting for notebook');};
  await until(()=>document.documentElement.dataset.ready==='true' && document.getElementById('status').textContent.startsWith('Current'));
  const [{Notebook,newDraft,makeCell},{editorFor},binary]=await Promise.all([
    import('/web/notebook/edit-model.mjs'),import('/web/editor/cell-editor.mjs'),fetch('/artifacts/roclet.wasm').then(r=>r.arrayBuffer()),
  ]);
  const notebook=new Notebook(binary,{save:async()=>{},list:async()=>[]},{debounce:100000,timeout:120000});
  const setup = async (sources, files = []) => {
    const record = {...newDraft('Notebook tests'), autoRun:false, preamble:'app [] {}', files,
      cells:sources.map(s=>makeCell('code',s))};
    await notebook.initialize({record});
    notebook.cancelPending();
  };
  const tests=result=>result.evaluation?.tests ?? [];
  const passed=result=>tests(result).map(t=>t.passed);
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const report=[];
  await setup(['expect 2 + 2 == 4']);let result=await notebook.run();
  assert(result.status==='ok' && same(passed(result),[true]) && result.evaluation.values.length===0,'Standalone passing test did not execute');
  assert(notebook.status.includes('1 test passed'),'Passing tests are absent from notebook status');
  await setup(['expect 2 + 2 == 5']);result=await notebook.run();
  assert(result.status==='partial' && same(passed(result),[false]) && notebook.status.startsWith('Needs attention'),'Standalone failing test looked current');
  report.push('standalone passing/failing tests execute without value roots');
  await setup(['x = 2','expect x == 2\nexpect x == 3','x * 2','out_independent = 99']);result=await notebook.run();
  assert(same(passed(result),[true,false]),'Multiple expects in a cell did not execute');
  assert(result.workspaceCache.frontend_builds===1 && result.workspaceCache.lowerings===1 && result.workspaceCache.executions===4,'Tests compiled separately instead of sharing one checked graph/image');
  assert(same(result.evaluation.values.map(v=>v.text),['4.0','99.0']),'Assertion failure discarded independent values');
  const testRoots=result.model.cells[1].expectations;
  assert(result.graph.definitions.find(d=>d.name===testRoots[0]).dependencies.includes('x'),'Assertion dependencies are missing');
  notebook.editCell(0,'x = 3');notebook.cancelPending();result=await notebook.run(undefined,{automatic:true});
  assert(same(passed(result),[false,true]),'Changed dependency did not rerun assertions');
  assert(result.plan.reused.includes('out_independent'),'Unrelated output was not reused');
  notebook.editCell(1,'expect x == 3\nexpect x == 3');notebook.cancelPending();result=await notebook.run(undefined,{automatic:true});
  assert(same(notebook.result.evaluation.tests.map(t=>t.passed),[true,true]),'Assertion edit did not restore success');
  assert(result.plan.reused.includes('out_independent'),'Test edit invalidated independent output');
  const forced=await notebook.run(1);assert(testRoots.every(root=>forced.plan.evaluate.includes(root)),'Selected test-only cell was not forced');
  assert(forced.workspaceCache.frontend_builds===0 && forced.workspaceCache.lowerings===0 && forced.workspaceCache.executions===2,'A selected test rerun rebuilt the checked graph/image');
  report.push('dependency edits, assertion edits, selected test cells and independent value reuse');
  await setup(['expect True','expect False']);await notebook.run();
function fixture(notebook, prepare) {
  const draft=structuredClone(notebook.state);
  prepare(draft);
  notebook.replaceCells(draft.cells,draft.preamble);
}
  fixture(notebook,s=>s.cells.reverse());notebook.cancelPending();result=await notebook.run(undefined,{automatic:true});
  assert(same(passed(result),[false,true]),'Reordering tests reused the wrong outcomes');
  fixture(notebook,s=>s.cells.unshift(makeCell('code','expect 1 == 1')));notebook.cancelPending();result=await notebook.run(undefined,{automatic:true});
  assert(same(notebook.result.evaluation.tests.map(t=>t.passed),[true,false,true]),'Inserting a test reused another test outcome');
  fixture(notebook,s=>s.cells.splice(1,1));notebook.cancelPending();await notebook.run(undefined,{automatic:true});
  assert(notebook.result.evaluation.tests.length===2 && notebook.result.evaluation.tests.every(t=>t.passed),'Deleted failed test survived');
  report.push('test reorder, insertion and deletion preserve correct result identities');
  await setup(['import Numbers\nexpect Numbers.answer == 42'],[{path:'Numbers.roc',source:'module [answer]\nanswer = 42\nexpect False\n'}]);result=await notebook.run();
  assert(result.status==='ok' && same(passed(result),[true]),'Imported module test suite ran with notebook tests');
  await setup(['expect crash "test crash"','42']);result=await notebook.run();
  assert(result.status==='partial' && same(passed(result),[false]) && tests(result)[0].message.includes('test crash'),'Assertion crash was not reported as a test failure');
  assert(result.evaluation.values[0]?.text==='42.0','Assertion crash discarded independent value');
  report.push('imported tests are excluded; assertion crashes remain local failures');
  const {completionOptions}=await import('/web/compiler/compiler-tools.mjs');
  assert(completionOptions(notebook.result,'roclet_expect').length===0,'Synthetic assertion roots leaked into source completion');
  notebook.dispose();

  // Exercise the actual notebook UI, not only the model API.
  const $=id=>document.getElementById(id);
  assert(['document-menu','edit-menu','view-menu','help-menu'].every(id=>$(id)) && document.querySelector('.logo img'),'Upstream notebook menus or logo are missing');
  const theme=value=>document.querySelector(`button[data-theme="${value}"]`),preference=document.querySelector('button[data-theme][aria-pressed="true"]').dataset.theme;theme('dark').click();
  assert(document.documentElement.dataset.theme==='dark','The upstream theme picker did not apply');
  assert(getComputedStyle($('app-header')).backgroundColor===getComputedStyle(document.querySelector('.cell:not(.markdown-cell) .cell-body')).backgroundColor,'App header did not inherit the dark theme surface');
  theme(preference).click();
  report.push('upstream menus, logo and dark theme are preserved with the App header');
  $('auto').checked=false;$('auto').dispatchEvent(new Event('change'));
  $('source-view').click();await until(()=>!$('source-pane').hidden && document.querySelector('#source .cm-content'));
  const source=editorFor(document.querySelector('#source .cm-content'));
  const original='app [] {}\n# %%\nx = 2\n# %%\nexpect x == 2\nexpect x == 3\n# %%\nx * 2\n';
  source.view.dispatch({changes:{from:0,to:source.view.state.doc.length,insert:original},userEvent:'input'});
  $('run').click();await until(()=>$('status').textContent.startsWith('Needs attention'));
  $('notebook-view').click();await until(()=>!$('notebook').hidden);$('run').click();await until(()=>document.querySelector('#notebook .tests') && $('status').textContent.startsWith('Needs attention'));
  assert(document.querySelector('#notebook .tests').textContent.includes('1 failed, 1 passed'),'Notebook test summary is missing');
  assert([...document.querySelectorAll('#notebook .value[data-stale="false"] pre')].some(n=>n.textContent==='4.0'),'Independent current output is absent');
  const testEditor=[...document.querySelectorAll('#notebook .cm-content')].map(editorFor).find(e=>e.source.includes('expect x'));
  assert(testEditor && testEditor.source==='expect x == 2\nexpect x == 3','Tests changed notebook source');
  document.querySelector('#notebook .tests .result-heading button').click();
  assert(testEditor.view.state.doc.lineAt(testEditor.view.state.selection.main.from).number===2,'Failed assertion source link selected the wrong line');
  testEditor.view.dispatch({changes:{from:0,to:testEditor.view.state.doc.length,insert:'expect x == 2\nexpect x + 1 == 3'},userEvent:'input'});
  $('run').click();await until(()=>$('status').textContent.startsWith('Current') && $('status').textContent.includes('2 tests passed'));
  assert(document.querySelector('#notebook .tests').textContent.includes('Tests · 2 passed'),'Passing summary is missing');
  assert(!document.querySelector('#notebook .tests').classList.contains('diagnostic'),'Old failed styling survived a passing test');
  const testCard=testEditor.element.closest('.cell'),kind=testCard.querySelector('select');
  [...testCard.querySelectorAll('button')].find(b=>b.textContent==='Dependencies & timing').click();
  assert($('dependencies-content').textContent.includes('Test 1') && $('dependencies-content').textContent.includes('Test 2') && $('dependencies-content').textContent.includes('x:'),'Test cell dependency inspection is missing assertions');
  $('dependencies-dialog').close();
  kind.value='markdown';kind.dispatchEvent(new Event('change'));
  assert(!testCard.querySelector('.tests'),'Assertion results survived conversion to Markdown');
  $('source-view').click();await until(()=>!$('source-pane').hidden);
  source.view.dispatch({changes:{from:0,to:source.view.state.doc.length,insert:original.replace('expect x == 3','expect x + 1 == 3')},userEvent:'input'});
  assert(!document.querySelector('#notebook .tests'),'Raw source edit retained old assertion results');
  $('run').click();await until(()=>$('status').textContent.startsWith('Current') && $('status').textContent.includes('2 tests passed'));
  $('notebook-view').click();await until(()=>!$('notebook').hidden);$('run').click();await until(()=>document.querySelector('#notebook .tests') && $('status').textContent.startsWith('Current'));
  assert(document.documentElement.scrollWidth<=innerWidth,'Notebook overflows the viewport');
  report.push('notebook shows source-linked pass/fail summaries and preserves editable expect source');
  return {result:'pass',checks:report,status:$('status').textContent,overflow:false};
})()
