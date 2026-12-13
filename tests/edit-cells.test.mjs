import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CellSelection, insertionIndex, reorderCells, mergePlan, collapseValue,
  cardPlan, removePlan, runPlan, ownsClipboard, blurPlan, resultPlan, editCells,
  encodeCells, decodeCells, checkInsertion} from '../web/notebook/edit-cells.mjs';
import {Notebook, makeCell, newDraft} from '../web/notebook/edit-model.mjs';

test('stable keys survive reversed selection, removal and document replacement', () => {
  const selection = new CellSelection();
  selection.reconcile(['a', 'b', 'c', 'd']);
  selection.select('c');
  selection.move(-8, true);
  assert.deepEqual(selection.selected, ['a', 'b', 'c']);
  selection.reconcile(['b', 'c', 'd']);
  assert.deepEqual(selection.selected, ['b', 'c']);
  assert.equal(selection.focus, 'b');
  selection.mode = 'text';
  selection.reconcile(['d', 'b']);
  selection.select('removed');
  assert.equal(selection.mode, 'text');
  assert.deepEqual(selection.selected, ['b']);
  selection.all();
  assert.deepEqual(selection.selected, ['d', 'b']);
  selection.reconcile([]);
  assert.equal(selection.focus, null);
  assert.deepEqual(selection.selected, []);
});

test('repainting retains selection and an in-place key reorder updates its bounds', () => {
  const selection = new CellSelection(), keys = ['a', 'b', 'c'];
  selection.reconcile([...keys]);
  selection.select('a');
  selection.select('b', true);
  selection.reconcile(keys);
  assert.deepEqual(selection.selected, ['a', 'b']);
  keys.reverse();
  selection.reconcile(keys);
  assert.deepEqual(selection.selected, ['b', 'a']);
  assert.equal(selection.position('a'), 3);
  selection.reset();
  selection.reconcile(keys);
  assert.deepEqual(selection.selected, ['c']);
});

test('physical reorder and insertion match visible positions for every generated-slot layout', () => {
  for (let mask = 0; mask < 64; mask++) {
    const rows = Array.from({length:6}, (_, i) => ({kind:mask & (1 << i) ? 'code' : 'generated', i}));
    const visible = rows.filter(cell => cell.kind === 'code');
    for (let start = 0; start <= visible.length; start++) {
      assert.equal(insertionIndex(rows, start), visible[start]?.i ?? (visible.at(-1)?.i ?? -1) + 1);
      for (let width = 1; width <= visible.length - start; width++) {
        for (const down of [true, false]) {
          const result = reorderCells(rows, start, width, down);
          const destination = start + (down ? 1 : -1);
          if (destination < 0 || destination + width > visible.length) {
            assert.equal(result, null);
            continue;
          }
          const expected = visible.slice();
          expected.splice(destination, 0, ...expected.splice(start, width));
          let i = 0;
          for (const row of rows) assert.equal(result[row.i], row.kind === 'generated' ? row : expected[i++]);
        }
      }
    }
  }
});

test('merge and collapse work on contiguous editable cells without moving generated sections', () => {
  const code = makeCell(), generated = makeCell('generated'), markdown = makeCell('markdown');
  const attributed = {...code, attributes:'id=total'};
  const cells = [code, generated, attributed, markdown];
  assert.deepEqual(mergePlan(cells, 0, 1), {indices:[0, 2], attributes:'id=total'});
  assert.equal(mergePlan(cells, 2, 1), null);
  assert.throws(() => mergePlan(cells, 1, 2), /same type/);
  assert.throws(() => mergePlan([attributed, generated, attributed], 0, 2), /separate attributes/);
  assert.equal(collapseValue([code, {...code, collapsed:true}]), true);
  assert.equal(collapseValue([{...code, collapsed:true}]), false);
  assert.equal(collapseValue([code], false), false);
});

test('clipboard limits apply to UTF-8 bytes and never transfer stale results or editor identity', () => {
  const cell = {...makeCell('markdown', '猫🐦'), attributes:'id=title', outputs:['old']};
  const [copy] = decodeCells(encodeCells([cell]), true);
  assert.notEqual(copy.key, cell.key);
  assert.deepEqual(copy, {...cell, key:copy.key, outputs:[]});
  assert.throws(() => decodeCells('plain text', true), /unsupported/);
  assert.throws(() => decodeCells(encodeCells([makeCell('generated')]), true), /invalid/);
  assert.throws(() => decodeCells('Roclet cells v1\n[null]'), /invalid/);
  assert.equal(decodeCells('🐦'.repeat(65536))[0].source.length, 131072);
  assert.throws(() => decodeCells('🐦'.repeat(65536) + 'a'), /256 KiB/);
  assert.throws(() => checkInsertion(Array(500).fill(cell), [cell]), /500 cells/);
});

test('an IME edit sequence coalesces and undo invalidates redo after a new edit', async t => {
  const session = {invalidate(){}, stop(){}};
  const notebook = new Notebook(null, {save:async () => {}}, {session, debounce:60000});
  t.after(() => notebook.dispose());
  notebook.state = newDraft();
  const file = notebook.state.serverFile = {path:'draft.roc'};
  notebook.editCell(0, 'n', true);
  assert.equal(notebook.timer, null);
  notebook.editCell(0, '猫');
  assert.ok(notebook.timer);
  assert.equal(notebook.history.length, 1);
  notebook.undo();
  assert.equal(notebook.state.cells[0].source, '');
  assert.equal(notebook.state.serverFile, file);
  notebook.undo(true);
  assert.equal(notebook.state.cells[0].source, '猫');
  notebook.undo();
  notebook.editCell(0, '🐦');
  notebook.undo(true);
  assert.equal(notebook.state.cells[0].source, '🐦');
  await notebook.saveChain;
});

test('Roc card and action plans agree through a reverse selection, collapse, editing and deletion', () => {
  const a = makeCell(), b = makeCell('markdown'), c = makeCell(), hidden = makeCell('generated');
  b.collapsed = c.collapsed = true;
  const selection = new CellSelection(), cells = [a, b, c];
  selection.reconcile(cells.map(cell => cell.key));
  selection.select(c.key);
  selection.select(b.key, true);
  const plan = cardPlan(selection, cells);
  assert.deepEqual(selection.targets(a.key), [a.key]);
  assert.deepEqual(selection.targets(c.key), [b.key, c.key]);
  assert.equal(plan.allCollapsed, true);
  assert.deepEqual(plan.card(1), {
    active: true, focused: true, current: true, selected: true, editing: false,
    collapsed: true, editor: false, preview: false, group: true,
    disableUp: false, disableDown: true, disableMerge: false, markdown: true,
  });
  selection.edit(b.key);
  const edited = cardPlan(selection, cells).card(1);
  assert(edited.editor && edited.editing && !edited.collapsed && !edited.preview);
  assert(b.collapsed);
  const blur = {same:true, connected:true, inside:false, current:true, collapsed:true};
  assert.equal(blurPlan(selection, blur), 'collapse');
  for (const fact of [{same:false}, {inside:true}, {connected:false}]) {
    assert.equal(blurPlan(selection, {...blur, ...fact}), 'ignore');
  }
  assert.deepEqual(removePlan([a, hidden, b, c], 1, 2), {focus:1, cells:[a, hidden]});
  assert.deepEqual(removePlan([a, hidden, b, c], 0, 3), {focus:0, cells:[hidden]});
  assert.equal(removePlan(cells, 2, 2), null);
});

test('Roc routes notebook execution, clipboard and header navigation across actual cell keys', () => {
  const selection = new CellSelection(), code = makeCell(), markdown = makeCell('markdown');
  selection.reconcile([code.key, markdown.key]);
  selection.select(code.key);
  assert.deepEqual(runPlan(selection, code, true, false, true), {add:false, focus:markdown.key, action:'evaluate'});
  assert.deepEqual(runPlan(selection, markdown, true, false, true), {add:true, focus:undefined, action:'parse'});
  assert.deepEqual(runPlan(selection, markdown, false, false, true), {add:false, focus:markdown.key, action:'preview'});
  assert.equal(selection.adjacent(null, true), code.key);
  assert.equal(selection.adjacent(code.key, false), null);
  assert.equal(selection.adjacent(markdown.key, true), undefined);
  assert.equal(selection.adjacent(markdown.key, false), code.key);
  const copy = {loading:false, notebook:true, inside:true, native:false, paste:false, text:false};
  assert(ownsClipboard(selection, copy));
  for (const fact of [{loading:true}, {notebook:false}, {inside:false}, {native:true}, {text:true}]) {
    assert(!ownsClipboard(selection, {...copy, ...fact}));
  }
  selection.edit(code.key);
  assert(!ownsClipboard(selection, {...copy, paste:true}));
  selection.deactivate();
  assert(!ownsClipboard(selection, copy));
});

test('Roc edits preserve Unicode text and UTF-8 compiler spans through the browser adapter', () => {
  const source = 'x = 1\n# 例\n{\n    x\n}';
  const facts = {errors: [], statements: [{kind:'expr', start:Buffer.byteLength('x = 1\n# 例\n'), end:Buffer.byteLength(source)}]};
  const parsed = {model:{cells:[{facts}, {}, {}]}};
  const hidden = makeCell('generated');
  const merged = editCells([makeCell('code', source), hidden, makeCell('code', 'x')], [0, 2], 'merge', {parsed, attributes:'id=final'});
  assert.equal(merged.changed.attributes, 'id=final');
  assert.equal(merged.changed.source, 'x = 1\n# 例\n# {\n#     x\n# }\nx');
  assert.equal(merged.cells[1], hidden);
  const split = editCells([makeCell('code', 'a🙂b')], [0], 'split', {at:2});
  assert.deepEqual(split.cells.map(c => c.source), ['a', '🙂b']);
  assert.equal(split.focus, split.cells[1].key);
  const original = {...makeCell('code', 'a'.repeat(160000)), collapsed:true, outputs:[{source:'old'}]};
  const large = editCells([original], [0], 'split', {at:2});
  assert.equal(large.cells[1].source.length, 159998);
  const changed = editCells([original], [0], 'kind', {target:'markdown'}).changed;
  assert.equal(changed.kind, 'markdown');
  assert.equal(changed.collapsed, false);
  assert.deepEqual(changed.outputs, []);
  assert.throws(() => editCells([hidden], [0], 'kind', {target:'code'}), /Generated/);
});

test('Roc paints real evaluation payloads across slider preview, failure, recovery and source view', () => {
  const state = newDraft();
  const cell = state.cells[0], markdown = makeCell('markdown', 'hello');
  state.cells.push(markdown);
  state.savedResults = {snapshots:[{cell:0, text:'imported'}], events:[{cell:0, message:'unverified'}]};
  cell.outputs = [{source:'saved'}];
  const cards = new Map(state.cells.map(c => [c.key, {observations:{}}]));
  const notebook = {state};
  const paint = () => resultPlan(notebook, cards);
  const imported = paint().row(0);
  assert(imported.imported && imported.snapshot && imported.importedDebug);
  assert(paint().row(1).fallback);
  const result = {
    graph:{}, status:'ok', model:{cells:[{output:'x'}]}, rendering:[{cell:1, events:[]}],
    evaluation:{status:'ok', values:[{root:'x', display:{kind:'slider'}}], events:[{cell:0}], tests:[{cell:0}]},
  };
  notebook.result = result;
  const output = paint();
  assert(output.row(1).markdown && !output.row(1).fallback);
  assert.equal(output.row(0).value, 'current');
  assert.equal(output.row(0).tests, 'current');
  assert.equal(output.row(0).debug, 'current');
  assert(!output.row(0).imported && !output.row(0).importedDebug && !output.row(0).snapshot);
  cards.get(cell.key).observations = {value:{}, debug:{}};
  notebook.result = null;
  notebook.presentation = {result};
  const preview = paint();
  assert(!preview.diagnostics);
  assert.equal(preview.row(0).value, 'retain');
  assert.equal(preview.row(0).tests, 'preview');
  assert.equal(preview.row(0).debug, 'preview');
  result.status = 'partial';
  result.evaluation.root_errors = [{root:'x', failure:'failed'}];
  assert(!paint().row(0).error);
  notebook.result = result;
  assert(paint().row(0).error && !paint().failure);
  result.status = 'ok';
  result.model.cells = [{}];
  result.evaluation = {status:'ok', values:[]};
  state.mode = 'source';
  const cleared = paint();
  assert(cleared.sourceTests && cleared.sourceValues);
  assert.equal(cleared.row(0).value, 'clear');
  assert.equal(cleared.row(0).tests, 'clear');
  assert.equal(cleared.row(0).debug, 'clear');
});
