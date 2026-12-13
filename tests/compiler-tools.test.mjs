import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isVisibleDiagnostic} from '../web/compiler/compiler-tools.mjs';

const empirical=noun=>`This ${noun} was not taken during compile-time evaluation.\nNote: This warning is empirical; it only describes the compile-time evaluation that ran for this definition.`;
test('empirical branch warnings are hidden for both mapped and raw compiler diagnostics',()=>{
  for(const noun of ['match alternative','if branch']) {
    assert.equal(isVisibleDiagnostic({severity:'warning',title:'Unused Branch',message:empirical(noun)}),false);
    assert.equal(isVisibleDiagnostic({severity:'warning',code:'roc-check',message:`**Unused Branch**\n${empirical(noun)}`}),false);
  }
});
test('errors and actionable warnings remain visible, including genuine unreachable branches',()=>{
  for(const diagnostic of [
    {severity:'error',title:'Unused Branch',message:empirical('match alternative')},
    {severity:'warning',title:'Unused Variable',message:'The variable is never used.'},
    {severity:'warning',title:'Unused Branch',message:'This branch can never be reached.'},
    {severity:'warning',title:'Unreachable Pattern',message:'This alternative is covered by an earlier pattern.'},
    {severity:'error',code:'roc-check',message:'**Type Mismatch**'},
  ])assert.equal(isVisibleDiagnostic(diagnostic),true);
});

test('compiler ranges map repeated names in Unicode cells in one pass per mapping', async () => {
  const {symbols, renameEdits, completionOptions} = await import('../web/compiler/compiler-tools.mjs');
  for (const n of [8, 64, 500]) {
    let reads = 0;
    const cells = Array.from({length:n}, () => ({body_start:100, source:'🐦 x x'}));
    const mappings = cells.map((_,i) => ({
      cell:i, source_start:100, get generated_start() { ++reads; return i * 10; }, generated_end:i * 10 + 8,
    }));
    const spans = cells.flatMap((_,i) => [5,7].map(offset => ({start:10*i + offset, end:10*i + offset+1})));
    const definition = {name:'x',type:'U64',name_region:spans[0],references:spans.slice(1).reverse(),rename_safe:true};
    const synthetic = {name:'roclet_expect_1',name_region:{start:5,end:5}};
    const result = {model:{cells}, mappings, graph:{}, evaluation:{definitions:[definition,synthetic],binders:['x']}};
    assert.deepEqual(symbols(result)[0].locations[0], {cell:0,from:3,to:4});
    const edits = renameEdits(result,n-1,5,'renamed');
    assert.equal(edits.length,2*n);
    assert.deepEqual(edits[0], {cell:n-1,from:5,to:6,insert:'renamed'});
    assert.deepEqual(edits.at(-1), {cell:0,from:3,to:4,insert:'renamed'});
    assert.deepEqual(completionOptions(result,'x'), [{label:'x',detail:'U64'}]);
    assert.deepEqual(completionOptions(result,'roclet_expect'), []);
    assert.ok(reads <= 10*n);
  }
});
