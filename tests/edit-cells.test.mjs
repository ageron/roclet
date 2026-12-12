import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CellSelection, insertionIndex, reorderCells, mergePlan, collapseValue,
  encodeCells, decodeCells, checkInsertion} from '../web/edit-cells.mjs';
import {Notebook, makeCell, newDraft} from '../web/edit-model.mjs';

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
