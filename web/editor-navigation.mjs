import { EditorSelection, findColumn } from '@codemirror/state';
import { editor } from './roc.mjs';

// Editor.decide returns a movement request. CodeMirror supplies the pixel
// geometry and owns the resulting selection transaction.
const LINE = 0, PAGE = 1, EDGE = 2, COLLAPSE = 3, CROSS = 4;
export function canCorrect(view, doc, selectionCurrent) {
  return editor(8, +view.hasFocus, +(view.state.doc === doc), +selectionCurrent, +view.composing);
}

// Keep CodeMirror's pixel goal across short lines, pages and editor boundaries.
export function horizontalGoal(view, range = view.state.selection.main) {
  if (range.goalColumn != null) return range.goalColumn;
  const coords = view.coordsAtPos(range.head, range.assoc);
  return coords ? coords.left - view.contentDOM.getBoundingClientRect().left : 18;
}
export function cursorOnLine(view, line, goal) {
  const rendered = line.to >= view.viewport.from && line.from <= view.viewport.to;
  const coords = rendered ? view.coordsAtPos(line.from) : null, rect = view.contentDOM.getBoundingClientRect();
  let pos = coords && view.posAtCoords({x:rect.left + goal,y:(coords.top + coords.bottom) / 2}, true);
  // CodeMirror's column helper accounts for tabs and grapheme clusters when the
  // target line is not yet drawn. A measurement refines it after scrolling.
  if (pos == null || pos < line.from || pos > line.to) pos = line.from + findColumn(line.text, Math.max(0,Math.round((goal - 18) / view.defaultCharacterWidth)), view.state.tabSize);
  return EditorSelection.cursor(pos, 0, undefined, goal);
}
export function enterAtBoundary(view, forward, goal) {
  const line = view.state.doc.line(forward ? 1 : view.state.doc.lines);
  const range = cursorOnLine(view, line, goal);
  view.dispatch({selection:range,scrollIntoView:true,userEvent:'select'}); view.focus();
  const expected = view.state.selection, doc = view.state.doc;
  view.requestMeasure({
    read: () => cursorOnLine(view, line, goal),
    write: measured => {
      if (canCorrect(view, doc, view.state.selection === expected) && measured.head !== range.head) view.dispatch({selection:measured,scrollIntoView:true,userEvent:'select'});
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
  const includeBoundary = line => editor(2, motion, +extend, +(line.number === edge));
  const height = Math.max(view.defaultLineHeight, Math.min(view.scrollDOM.clientHeight, visibleHeight(view)) - view.defaultLineHeight);
  const ranges = [];
  for (const range of state.selection.ranges) {
    const line = state.doc.lineAt(range.head);
    let route = editor(1, motion, +extend, state.selection.ranges.length, +range.empty, +(line.number === edge));
    if (route === CROSS) {
      if (adjacent?.(forward, horizontalGoal(view,range))) return true;
      route = motion;
    }
    if (route === COLLAPSE) {
      ranges.push(EditorSelection.cursor(forward ? range.to : range.from));
      continue;
    }
    const goal = horizontalGoal(view,range), start = EditorSelection.cursor(range.head,range.assoc,undefined,goal);
    const target = route === EDGE ? state.doc.line(edge)
      : state.doc.lineAt(view.moveVertically(start,forward,route === PAGE ? height : undefined).head);
    const moved = includeBoundary(target)
      ? EditorSelection.cursor(forward ? state.doc.length : 0, 0, undefined, goal)
      : cursorOnLine(view,target,goal);
    ranges.push(extend ? EditorSelection.range(range.anchor,moved.head,goal) : moved);
  }
  view.dispatch({selection:EditorSelection.create(ranges,state.selection.mainIndex),scrollIntoView:true,userEvent:'select'});
  const expected=view.state.selection, doc=view.state.doc;
  view.requestMeasure({
    read:()=>expected.ranges.map(r=>{
      const line = doc.lineAt(r.head);
      if (includeBoundary(line)) return r;
      const measured=cursorOnLine(view,line,r.goalColumn ?? horizontalGoal(view,r));
      return extend ? EditorSelection.range(r.anchor,measured.head,measured.goalColumn) : measured;
    }),
    write:measured=>{if(canCorrect(view,doc,view.state.selection===expected) && measured.some((r,i)=>r.head!==expected.ranges[i].head)) view.dispatch({selection:EditorSelection.create(measured,expected.mainIndex),scrollIntoView:true,userEvent:'select'});},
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
  view.dispatch({selection:EditorSelection.create(ranges,view.state.selection.mainIndex),scrollIntoView:true,userEvent:'select'}); return true;
}
