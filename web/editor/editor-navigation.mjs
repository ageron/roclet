import { EditorSelection, findClusterBreak } from '@codemirror/state';
import { editor, cells } from '../ports/roc.mjs';
import { descendingByNumber } from '../shared/ordering.mjs';

// Editor.decide returns a movement request. CodeMirror supplies the pixel
// geometry and owns the resulting selection transaction.
const LINE = 0, PAGE = 1, EDGE = 2, COLLAPSE = 3, CROSS = 4;
const COLUMNS = 101;
export function canCorrect(view, doc, selectionCurrent) {
  return editor(8, +view.hasFocus, +(view.state.doc === doc), +selectionCurrent, +view.composing);
}

// Keep CodeMirror's pixel goal across short lines, pages and editor boundaries.
function horizontalGoal(view, range = view.state.selection.main) {
  if (range.goalColumn != null) return range.goalColumn;
  const coords = view.coordsAtPos(range.head, range.assoc);
  return coords ? coords.left - view.contentDOM.getBoundingClientRect().left : 18;
}

function regional(code) { return code >= 0x1f1e6 && code <= 0x1f1ff; }
function clusterEnd(text, offset) {
  // CodeMirror counts consecutive regional indicators backwards to pair
  // them. At a known cluster boundary the count is already even. Consume
  // pairs directly in long runs, leaving the last pair and any extending
  // marks or joiners to CodeMirror.
  if (regional(text.codePointAt(offset)) && regional(text.codePointAt(offset + 2))
      && regional(text.codePointAt(offset + 4))) return offset + 4;
  return findClusterBreak(text, offset);
}

// Ranges are ordered by source position. Their goals and their destination
// offsets can be in any order. Use the same stable radix pass for both.
function ascending(items, key) {
  return items.some((item, i) => i && key(items[i - 1]) > key(item))
    ? descendingByNumber(items, item => -key(item)) : items;
}

function offscreenOffsets(text, tabSize, requests) {
  const ordered = ascending(requests, r => r.column);
  const words = [COLUMNS, tabSize, ordered.length];
  for (const request of ordered) words.push(request.column);
  // Every cluster consumes at least one column. Never send a long suffix
  // after the rightmost goal. Roc resolves tab stops and clamps each goal.
  const limit = ordered.at(-1).column;
  for (let i = 0, count = 0; i < text.length && count < limit; count++) {
    const tab = text.charCodeAt(i) === 9;
    i = clusterEnd(text, i);
    words.push(i * 2 + Number(tab));
  }
  const offsets = cells(words);
  for (let i = 0; i < ordered.length; i++) ordered[i].offset = offsets[i];
}

function movedRange(anchor, head, goal) {
  return anchor == null ? EditorSelection.cursor(head, 0, undefined, goal)
    : EditorSelection.range(anchor, head, goal);
}

// Flush one column request per offscreen line, including during deferred
// remeasurement. Rendered positions always use CodeMirror's pixel geometry.
function resolveRanges(view, ranges) {
  const pending = new Map();
  for (let i = 0; i < ranges.length; i++) {
    const {line, goal, anchor} = ranges[i];
    if (!line) continue; // collapsed or extended to the document edge
    const rendered = line.to >= view.viewport.from && line.from <= view.viewport.to;
    const coords = rendered && view.coordsAtPos(line.from);
    if (coords) {
      const x = view.contentDOM.getBoundingClientRect().left + goal;
      const pos = view.posAtCoords({x, y:(coords.top + coords.bottom) / 2}, true);
      if (pos != null && pos >= line.from && pos <= line.to) {
        ranges[i] = movedRange(anchor, pos, goal);
        continue;
      }
    }
    const column = Math.min(0xffffffff, Math.max(0, Math.round((goal - 18) / view.defaultCharacterWidth)));
    if (!pending.has(line.number)) pending.set(line.number, []);
    pending.get(line.number).push({i, column});
  }
  for (const requests of pending.values()) {
    const {line} = ranges[requests[0].i];
    offscreenOffsets(line.text, view.state.tabSize, requests);
    for (const {i, offset} of requests) {
      const {anchor, goal} = ranges[i];
      ranges[i] = movedRange(anchor, line.from + offset, goal);
    }
  }
  return ranges;
}

// EditorSelection.create normalizes overlapping ranges by repeatedly
// splicing the array. Coalesce in one pass when many cursors converge on
// a short line, keeping CodeMirror's direction and main-index semantics.
function selectionOf(ranges, mainIndex) {
  if (ranges.length === 1) return EditorSelection.create(ranges);
  const main = ranges[mainIndex], merged = [];
  for (const range of ascending(ranges, r => r.from)) {
    const prev = merged.at(-1);
    if (prev && (range.empty ? range.from <= prev.to : range.from < prev.to)) {
      const to = Math.max(prev.to, range.to);
      merged[merged.length - 1] = range.anchor > range.head
        ? EditorSelection.range(to, prev.from) : EditorSelection.range(prev.from, to);
    } else merged.push(range);
    if (range === main) mainIndex = merged.length - 1;
  }
  return EditorSelection.create(merged, mainIndex);
}

function cursorOnLine(view, line, goal) {
  return resolveRanges(view, [{line, goal}])[0];
}
export function enterAtBoundary(view, forward, goal) {
  const line = view.state.doc.line(forward ? 1 : view.state.doc.lines);
  const range = cursorOnLine(view, line, goal);
  view.dispatch({selection:range,scrollIntoView:true,userEvent:'select'}); view.focus();
  const expected = view.state.selection, doc = view.state.doc;
  const current = () => canCorrect(view, doc, view.state.selection === expected);
  view.requestMeasure({
    read: () => current() ? cursorOnLine(view, line, goal) : null,
    write: measured => {
      if (measured && current() && measured.head !== range.head) view.dispatch({selection:measured,scrollIntoView:true,userEvent:'select'});
    },
  });
}
// The part of a notebook panel's scroller not covered by its sticky title bar.
function visibleHeight(view) {
  const scroller = view.dom.closest('.panel-scroll');
  if (!scroller) return view.dom.ownerDocument.defaultView.innerHeight - 110;
  return scroller.clientHeight - (scroller.querySelector(':scope > .panel-title')?.offsetHeight ?? 0);
}
export function moveVertical(view, forward, page, extend, adjacent) {
  const {state} = view, edge = forward ? state.doc.lines : 1;
  const motion = page === 'edge' ? EDGE : page ? PAGE : LINE;
  // A keypress has four possible source states and two destination states.
  // Reuse the pure Roc decisions for matching cursors and the measurement pass.
  const routes = [], boundaries = [];
  const includeBoundary = line => {
    const atEdge = +(line.number === edge);
    return boundaries[atEdge] ??= editor(2, motion, +extend, atEdge);
  };
  const height = Math.max(view.defaultLineHeight, Math.min(view.scrollDOM.clientHeight, visibleHeight(view)) - view.defaultLineHeight);
  const ranges = [];
  // With unwrapped lines the vertical probe only needs the destination row.
  // Probe at the left edge even for one cursor. CodeMirror's offscreen
  // column estimate recounts preceding regional indicators at each flag.
  const shareRow = !view.lineWrapping;
  let sourceRow, target;
  for (const range of state.selection.ranges) {
    const line = state.doc.lineAt(range.head);
    const atEdge = +(line.number === edge), empty = +range.empty;
    let route = routes[2 * atEdge + empty] ??= editor(1, motion, +extend, state.selection.ranges.length, empty, atEdge);
    if (route === CROSS) {
      if (adjacent?.(forward, horizontalGoal(view,range))) return true;
      route = motion;
    }
    if (route === COLLAPSE) {
      ranges.push(EditorSelection.cursor(forward ? range.to : range.from));
      continue;
    }
    const goal = horizontalGoal(view,range);
    if (route === EDGE) target ??= state.doc.line(edge);
    else if (!shareRow || sourceRow !== line.number) {
      sourceRow = line.number;
      const start = EditorSelection.cursor(range.head, range.assoc, undefined, shareRow ? 0 : goal);
      target = state.doc.lineAt(view.moveVertically(start,forward,route === PAGE ? height : undefined).head);
    }
    const anchor = extend ? range.anchor : null;
    ranges.push(includeBoundary(target)
      ? movedRange(anchor, forward ? state.doc.length : 0, goal)
      : {line:target, goal, anchor});
  }
  const selection = selectionOf(resolveRanges(view, ranges), state.selection.mainIndex);
  view.dispatch({selection,scrollIntoView:true,userEvent:'select'});
  const expected = view.state.selection, doc = view.state.doc;
  const current = () => canCorrect(view, doc, view.state.selection === expected);
  view.requestMeasure({
    read: () => current() ? resolveRanges(view, expected.ranges.map(r => {
      // Collapsed and coalesced ranges have an exact endpoint and no
      // surviving pixel goal. Guessing from an offscreen endpoint can move
      // the caret back to column zero.
      if (r.goalColumn == null) return r;
      const line = doc.lineAt(r.head);
      if (includeBoundary(line)) return r;
      return {line, goal:r.goalColumn, anchor:extend ? r.anchor : null};
    })) : null,
    write: measured => {
      if (measured && current() && measured.some((r, i) => r.head !== expected.ranges[i].head)) {
        view.dispatch({selection:selectionOf(measured,expected.mainIndex),scrollIntoView:true,userEvent:'select'});
      }
    },
  });
  return true;
}
export function smartHome(view, extend = false) {
  // CodeMirror keeps ranges in document order. Send each line only once.
  let previous, indent;
  const ranges = view.state.selection.ranges.map(range => {
    const line = view.state.doc.lineAt(range.head), column = range.head - line.from;
    if (previous !== line.number) {
      indent = editor(3, 0, 0, 0, 0, 0, line.text);
      previous = line.number;
    }
    const target = line.from + editor(4, column, indent);
    return extend ? EditorSelection.range(range.anchor,target) : EditorSelection.cursor(target);
  });
  view.dispatch({selection:selectionOf(ranges,view.state.selection.mainIndex),scrollIntoView:true,userEvent:'select'}); return true;
}
