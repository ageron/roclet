import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {register} from 'node:module';

// Use the deployed import map and unmodified CodeMirror modules in Node.
// Only DOM measurements are simulated. The transactions and Roc calls are real.
const html = new URL('../web/edit.html', import.meta.url);
const {imports} = JSON.parse(readFileSync(html, 'utf8').match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]);
register('data:text/javascript,' + encodeURIComponent(`
  let urls;
  export function initialize(data) { urls = data; }
  export function resolve(id, context, next) { return next(urls[id] ?? id, context); }
`), {data:Object.fromEntries(Object.entries(imports).map(([key, path]) => [key, new URL(path, html).href]))});
const {EditorSelection, EditorState, findColumn} = await import('@codemirror/state');
const {EditorView, BlockType} = await import('@codemirror/view');
const {moveVertical, smartHome} = await import('../web/editor/editor-navigation.mjs');

const pixels = column => 18 + column * 8;
function fixture(text, goals, main = 0, tabSize = 4) {
  const ranges = goals.map((goal, i) => EditorSelection.cursor(i + 1, 0, undefined, pixels(goal)));
  const state = EditorState.create({
    doc:'x'.repeat(goals.length + 1) + '\n' + text,
    selection:EditorSelection.create(ranges, main),
    extensions:[EditorState.allowMultipleSelections.of(true), EditorState.tabSize.of(tabSize)],
  });
  const last = state.doc.line(2);
  return {
    state, last, hasFocus:true, composing:false, lineWrapping:false,
    dom:{closest:() => null, ownerDocument:{defaultView:{innerHeight:640}}},
    scrollDOM:{clientHeight:220}, contentDOM:{getBoundingClientRect:() => ({left:0})},
    defaultCharacterWidth:8, defaultLineHeight:20,
    viewport:{from:0, to:last.from - 1},
    coordsAtPos:() => null,
    probes:0, dispatches:0,
    moveVertically(start) {
      this.probes++;
      assert.equal(start.goalColumn, 0);
      return EditorSelection.cursor(last.from);
    },
    dispatch(spec) { this.dispatches++; this.state = this.state.update(spec).state; },
    requestMeasure(measure) { this.measure = measure; },
    reveal() {
      this.viewport = last;
      this.coordsAtPos = () => ({top:0, bottom:20});
      this.posAtCoords = ({x}) => last.from + (x - 18) / 8 + 1;
    },
  };
}

test('offscreen selection matches CodeMirror with unsorted goals, tabs, emoji and collisions', () => {
  const goals = [20, 0, 2, 9, 3, 1, 100, 4, 8, 5, 6, 7, 11, 10, 12, 13];
  for (const text of ['', 'a', '\t🙂é\t🇦🇺🇬🇧🇺🇸🇨🇦🇦🇧x', '🧑‍💻🇦🇧🇨🇩🇪🇫\u0301\t猫', 'a\tbb\tccdefghijklmnopqrstuvwxyz']) {
    for (const tabSize of [2, 4, 8]) {
      for (const main of [0, 1, 3, 5, 15]) {
        const view = fixture(text, goals, main, tabSize);
        const expected = EditorSelection.create(goals.map(goal =>
          EditorSelection.cursor(view.last.from + findColumn(text, goal, tabSize), 0, undefined, pixels(goal))), main);
        moveVertical(view, true, 'edge', false);
        assert.deepEqual(view.state.selection, expected);
        view.measure.write(view.measure.read());
        assert.deepEqual(view.state.selection, expected);
      }
    }
  }
});

test('remeasurement refines only the current selection and keeps independent pixel goals', () => {
  const goals = [2, 5, 8];
  for (const invalidate of ['none', 'blur', 'composition', 'selection', 'document']) {
    const view = fixture('abcdefghijk', goals, 1);
    moveVertical(view, true, 'edge', false);
    const expected = view.state.selection;
    view.reveal();
    const measured = view.measure.read();
    if (invalidate === 'blur') view.hasFocus = false;
    if (invalidate === 'composition') view.composing = true;
    if (invalidate === 'selection') view.state = view.state.update({selection:{anchor:0}}).state;
    if (invalidate === 'document') view.state = view.state.update({changes:{from:0, insert:'x'}}).state;
    view.measure.write(measured);
    if (invalidate === 'none') {
      assert.equal(view.dispatches, 2);
      assert.equal(view.state.selection.mainIndex, 1);
      assert.deepEqual(view.state.selection.ranges.map(r => r.goalColumn), goals.map(pixels));
      assert.deepEqual(view.state.selection.ranges.map(r => r.head), expected.ranges.map(r => r.head + 1));
    } else {
      assert.equal(view.dispatches, 1);
      assert.equal(view.measure.read(), null);
    }
  }
});

// Count actual target-line reads, plus elements shifted by array splices.
// Time on a shared CI machine cannot reliably discriminate these algorithms.
function work(text, run) {
  let reads = 0, shifted = 0;
  const {charCodeAt, codePointAt} = String.prototype, {splice} = Array.prototype;
  try {
    String.prototype.charCodeAt = function(i) {
      if (this.length === text.length) reads++;
      return charCodeAt.call(this, i);
    };
    String.prototype.codePointAt = function(i) {
      if (this.length === text.length) reads++;
      return codePointAt.call(this, i);
    };
    Array.prototype.splice = function(start, count) {
      if (count !== arguments.length - 2) shifted += Math.max(0, this.length - start - count);
      return Reflect.apply(splice, this, arguments);
    };
    run();
  } finally {
    String.prototype.charCodeAt = charCodeAt;
    String.prototype.codePointAt = codePointAt;
    Array.prototype.splice = splice;
  }
  return {reads, shifted};
}

test('a single vertical probe avoids repeated flag scans in CodeMirror itself', () => {
  for (const n of [64, 128, 256, 512, 1024]) {
    const text = '🇦🇺'.repeat(n);
    for (const page of [false, true]) {
      const view = fixture(text, [n]);
      // Let the vendored moveVertically perform its own offscreen estimate.
      view.moveVertically = EditorView.prototype.moveVertically;
      view.documentTop = 0;
      view.contentDOM.getBoundingClientRect = () => ({left:0, top:0, right:600, bottom:800});
      view.viewState = {paddingTop:0, docHeight:800, heightOracle:{textHeight:20}};
      view.coordsAtPos = pos => pos < view.last.from ? {top:0, bottom:20} : null;
      view.elementAtHeight = () => ({type:BlockType.Text, from:view.last.from, to:view.last.to});
      const {reads} = work(text, () => moveVertical(view, true, page, false));
      assert.equal(view.state.selection.main.head, view.last.to);
      assert.ok(reads > 0 && reads <= 16 * text.length, n + ' flags made ' + reads + ' reads');
    }
  }
});

test('multi-cursor jumps and deferred corrections scan each destination once per pass', () => {
  for (const n of [64, 128, 256, 512, 1024]) {
    for (const unit of ['a', '🇦🇺']) {
      const text = unit.repeat(2 * n), goals = Array.from({length:n}, (_, i) => n + i);
      for (const motion of ['edge', true, false]) {
        const view = fixture(text, goals, n >> 1);
        const {reads, shifted} = work(text, () => {
          moveVertical(view, true, motion, false);
          view.measure.write(view.measure.read());
        });
        assert.equal(view.probes, motion === 'edge' ? 0 : 1);
        assert.equal(view.dispatches, 1);
        assert.equal(view.state.selection.mainIndex, n >> 1);
        assert.deepEqual(view.state.selection.ranges.map(r => r.head - view.last.from), goals.map(g => g * unit.length));
        assert.ok(reads > 0 && reads <= 16 * text.length, n + ' cursors made ' + reads + ' reads');
        assert.ok(shifted <= n);
      }
    }
  }
});

test('converging cursors merge in one pass for short lines, Shift and Home', () => {
  for (const n of [64, 128, 256, 512, 1024]) {
    const goals = Array.from({length:n}, (_, i) => i + 1);
    for (const move of [v => moveVertical(v, true, 'edge', false), v => moveVertical(v, true, 'edge', true), smartHome]) {
      const view = fixture('x', goals, n >> 1);
      const {shifted} = work('x', () => move(view));
      assert.equal(view.state.selection.ranges.length, 1);
      assert.equal(view.state.selection.mainIndex, 0);
      assert.ok(shifted <= n, n + ' cursors shifted ' + shifted + ' elements');
    }
  }
});
