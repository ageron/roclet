import { cells as cellPlan, transform } from './roc.mjs';
import { makeCell } from './edit-model.mjs';

// site/Cells.roc owns positions, structural edits and clipboard policy.
// The host keeps keys and content local. Zero means no key in a selection.
const RECONCILE = 0, SELECT = 1, UP = 2, DOWN = 3, ALL = 4;
const INSERT = 5, REORDER = 6, MERGE = 7, COLLAPSE = 8;
const PASTE = 9, VALIDATE = 10, FITS = 11;
export class CellSelection {
  constructor() {
    this.keys = []; this.positions = new Map(); this.anchor = null; this.focus = null;
    this.active = false; this.mode = 'cells'; this.first = this.past = 0;
  }
  position(key) { return this.positions.get(key) ?? 0; }
  apply(action, value = 0, extend = false) {
    const result = cellPlan(action, this.keys.length, this.position(this.anchor), this.position(this.focus), value, +extend);
    if (!result.length) return;
    const [anchor, focus, first, past] = result;
    this.anchor = this.keys[anchor - 1] ?? null; this.focus = this.keys[focus - 1] ?? null;
    this.first = first; this.past = past;
    if (action !== RECONCILE) { this.active = true; this.mode = 'cells'; }
  }
  reconcile(keys) {
    const previous = this.position(this.focus);
    // Repaints often supply a fresh array in the same order. Keep an
    // independent snapshot so even an in-place reorder invalidates the index.
    if (keys.length !== this.keys.length || keys.some((key, i) => key !== this.keys[i])) {
      this.keys = keys.slice();
      this.positions = new Map();
      for (let i = 0; i < keys.length; i++) this.positions.set(keys[i], i + 1);
    }
    this.apply(RECONCILE, previous);
  }
  select(key, extend = false) { this.apply(SELECT, this.position(key), extend); }
  move(delta, extend = false) { this.apply(delta < 0 ? UP : DOWN, Math.abs(delta), extend); }
  get selected() { return this.keys.slice(this.first, this.past); }
  all() { this.apply(ALL); }
  edit(key) { this.select(key); this.mode = 'text'; }
  deactivate() { this.active = false; this.mode = 'cells'; }
  reset() { this.deactivate(); this.anchor = this.focus = null; }
  targets(key) {
    const [first, past] = cellPlan(PANEL, TARGET, mode(this), this.first, this.past, this.position(key));
    return this.keys.slice(first, past);
  }
  adjacent(key, forward) {
    const [target] = cellPlan(PANEL, ADJACENT, this.position(key), this.keys.length, +forward);
    // The header has no cell key. An absent target means the editor boundary.
    return target === 0 ? null : this.keys[target - 1];
  }
}

const kindCode = cell => cell?.kind === 'code' ? 1 : cell?.kind === 'markdown' ? 2 : 0;
function withKinds(header, cells) {
  for (const cell of cells) header.push(kindCode(cell));
  return cellPlan(header);
}
export function insertionIndex(cells, visiblePosition) {
  return withKinds([INSERT, visiblePosition], cells)[0];
}
export function reorderCells(cells, start, width, down) {
  const order = withKinds([REORDER, start, width, +down], cells);
  return order.length ? order.map(index => cells[index]) : null;
}
export function mergePlan(cells, start, width) {
  const metadata = cells.map(cell => {
    const kind = kindCode(cell);
    return kind && cell.attributes?.trim() ? kind + 2 : kind;
  });
  const [status, attributes, ...indices] = cellPlan([MERGE, start, width, ...metadata]);
  if (status === 1) throw new Error('Choose cells of the same type to merge.');
  if (status === 2) throw new Error('These cells have separate attributes. Keep them separate or remove the extra attributes before merging.');
  return indices.length ? {indices, attributes: cells[attributes - 1]?.attributes ?? ''} : null;
}
export function collapseValue(cells, override) {
  return !!cellPlan([COLLAPSE, override == null ? 2 : +override, ...cells.map(cell => +!!cell.collapsed)])[0];
}

// A structural change is one undoable edit. Transfer only selected source
// and compiler facts. Opaque identities and generated blocks stay in place.
export function editCells(cells, indices, event, {at = 0, target = '', parsed, attributes} = {}) {
  const first = cells[indices[0]];
  const parts = indices.map(index => {
    const facts = parsed?.model.cells[index].facts, last = facts?.statements.at(-1);
    return {
      source: cells[index].source, errors: !!facts?.errors.length, last: last?.kind ?? '',
      start: last?.start ?? 0, end: last?.end ?? 0,
    };
  });
  const request = {event, at, target, kind: first.kind, collapsed: !!first.collapsed, parts};
  const patch = JSON.parse(transform(86, JSON.stringify(request)));
  if (patch.error) throw new Error(patch.error);
  const {tail, ...fields} = patch;
  const changed = {...first, ...fields, attributes: attributes ?? first.attributes, outputs: []};
  delete changed.editorSelection;
  const inserted = tail.map(source => makeCell(changed.kind, source));
  const removed = new Set(indices.slice(1));
  const result = cells.filter((_, i) => !removed.has(i));
  result.splice(indices[0], 1, changed, ...inserted);
  if (inserted.length) checkInsertion(result, []);
  return {cells: result, changed, focus: inserted.at(-1)?.key ?? changed.key};
}

export const cellMime = 'application/x-roclet-cells+json';
const prefix = 'Roclet cells v1\n';
const byteLength = value => new TextEncoder().encode(value).length;
export function encodeCells(cells) {
  // Only editable source is copied. Computed results and browser identity are not.
  return prefix + JSON.stringify(cells.map(({kind, source, attributes}) => ({kind, source, attributes: attributes ?? ''})), null, 2);
}
export function decodeCells(text, structured = false) {
  const [action] = cellPlan(PASTE, byteLength(text), +text.startsWith(prefix), +structured);
  switch (action) {
    case 0: return [];
    case 1: return [makeCell('code', text)];
    case 2: break;
    case 3: throw new Error('The pasted cells exceed the 256 KiB notebook limit.');
    default: throw new Error('The clipboard contains an unsupported cell format.');
  }
  let cells;
  try { cells = JSON.parse(text.slice(prefix.length)); } catch { throw new Error('The clipboard contains malformed Roclet cells.'); }
  const kinds = Array.isArray(cells) ? cells.map(c => typeof c?.source === 'string' && typeof c?.attributes === 'string' ? kindCode(c) : 0) : [];
  if (!cellPlan([VALIDATE, ...kinds])[0]) throw new Error('The clipboard contains invalid Roclet cells.');
  return cells.map(c => ({...makeCell(c.kind, c.source), attributes: c.attributes}));
}
export function checkInsertion(existing, additions) {
  const count = existing.length + additions.length;
  if (!cellPlan(FITS, count, 0)[0] || !cellPlan(FITS, count, byteLength(JSON.stringify([...existing, ...additions])))[0]) {
    throw new Error('This prototype supports up to 500 cells and 256 KiB per notebook.');
  }
}

// Build these once per paint. One cell can own many tests and debug events,
// while roots have at most one current value, type or error.
export function indexResults(evaluation, transcript, saved) {
  const first = (items, field) => {
    const index = new Map();
    for (const item of items ?? []) if (!index.has(item[field])) index.set(item[field], item);
    return index;
  };
  const grouped = items => Map.groupBy(items ?? [], item => item.cell);
  return {
    values: first(evaluation?.values, 'root'),
    definitions: first(evaluation?.definitions, 'name'),
    errors: first(evaluation?.root_errors, 'root'),
    tests: grouped(evaluation?.tests),
    events: grouped(transcript),
    snapshots: grouped(saved?.snapshots),
    debug: grouped(saved?.events),
  };
}

// Panel.dispatch exchanges one word per card. Numeric tags stay here and in
// the Roc wire encoder, so event handlers only see named actions. Selection
// endpoints are editable positions, evaluation indexes include generated cells.
const PANEL = 100, CARDS = 0, RESULTS = 1, REMOVE = 2, RUN = 3, TARGET = 4, CLIPBOARD = 5, BLUR = 6, ADJACENT = 7;
const mode = selection => !selection.active ? 0 : selection.mode === 'cells' ? 1 : 2;
export function cardPlan(selection, cells) {
  const request = [PANEL, CARDS, mode(selection), selection.first, selection.past, selection.position(selection.focus)];
  for (const cell of cells) request.push((cell.kind === 'markdown') | (!!cell.collapsed << 1));
  const words = cellPlan(request);
  if (words.length !== cells.length + 2) throw Error('Invalid Roc card plan');
  return {
    count: words[0], allCollapsed: !!words[1],
    card(position) {
      const flags = words[position + 2];
      return {
        active: !!(flags & 1), focused: !!(flags & 2), current: !!(flags & 4),
        selected: !!(flags & 8), editing: !!(flags & 16), collapsed: !!(flags & 32),
        editor: !!(flags & 64), preview: !!(flags & 128), group: !!(flags & 256),
        disableUp: !!(flags & 512), disableDown: !!(flags & 1024), disableMerge: !!(flags & 2048),
        markdown: !!(flags & 4096),
      };
    },
  };
}

export function removePlan(cells, first, width) {
  const [focus, ...order] = cellPlan([PANEL, REMOVE, first, width, ...cells.map(kindCode)]);
  return focus == null ? null : {focus, cells: order.map(index => cells[index])};
}

export function runPlan(selection, cell, advance, insert, rendered) {
  const [add, focus, action] = cellPlan(PANEL, RUN, selection.position(cell.key), selection.keys.length,
    +(cell.kind === 'markdown'), +advance, +insert, +!!rendered);
  return action == null ? null : {add: !!add, focus: selection.keys[focus - 1], action: ['evaluate', 'preview', 'parse'][action]};
}

export function ownsClipboard(selection, {loading, notebook, inside, native, paste, text}) {
  return !!cellPlan(PANEL, CLIPBOARD, mode(selection), +loading, +notebook, +inside, +native, +paste,
    selection.past - selection.first, +text)[0];
}

export function blurPlan(selection, {same, connected, inside, current, collapsed}) {
  return ['ignore', 'finish', 'collapse'][cellPlan(PANEL, BLUR, mode(selection), +same, +connected,
    +inside, +current, +!!collapsed)[0]];
}

const observations = ['clear', 'retain', 'current', 'preview'];
export function resultPlan(notebook, cards) {
  const preview = !notebook.result && notebook.presentation;
  const result = notebook.result ?? preview?.result;
  const evaluation = result?.evaluation;
  const indexed = indexResults(evaluation, evaluation?.events, notebook.state.savedResults);
  const rendering = new Map(result?.rendering?.map(item => [item.cell, item.events]));
  const status = ['ok', 'partial', 'diagnostic'].indexOf(result?.status) + 1;
  const request = [PANEL, RESULTS, +!!preview, +!!notebook.diagnosticsDeferred, status, +!!result?.graph,
    +!!evaluation, +['ok', 'partial'].includes(evaluation?.status), +Array.isArray(evaluation?.values),
    +(notebook.state.mode === 'source')];
  for (const [index, cell] of notebook.state.cells.entries()) {
    const view = cards.get(cell.key), analyzed = result?.model?.cells?.[index];
    const root = analyzed?.output, value = indexed.values.get(root);
    const snapshots = analyzed?.outputs ?? cell.outputs;
    // A source read can flatten a persistent CodeMirror tree. Only visible
    // Markdown previews need to compare the literal text.
    const changed = cell.kind==='markdown' && !view?.preview?.hidden && view?.previewSource!==cell.source;
    request.push((cell.kind === 'code') | (!!root << 1) | (!!value << 2)
      | (['input', 'slider', 'widget', 'plotly'].includes(value?.display?.kind) << 3) | (indexed.tests.has(index) << 4)
      | (indexed.events.has(index) << 5) | (indexed.errors.has(root) << 6) | (!!view?.observations.value << 7)
      | (!!view?.observations.debug << 8) | (indexed.snapshots.has(index) << 9) | (changed << 10)
      | (rendering.has(index) << 11) | (!!snapshots?.length << 12) | (indexed.debug.has(index) << 13));
  }
  const words = cellPlan(request);
  if (words.length !== notebook.state.cells.length + 1) throw Error('Invalid Roc result plan');
  const flags = words[0];
  return {
    result, indexed, rendering, diagnostics: !!(flags & 1), failure: !!(flags & 2),
    transcript: flags & 4 ? evaluation?.events ?? [] : [],
    sourceTests: !!(flags & 8), sourceValues: !!(flags & 16),
    row(index) {
      const row = words[index + 1];
      return {
        value: observations[row & 3], tests: observations[(row >> 2) & 3], debug: observations[(row >> 4) & 3],
        blocked: !!(row & 64), error: !!(row & 128), imported: !!(row & 256),
        importedDebug: !!(row & 512), snapshot: !!(row & 1024), fallback: !!(row & 2048),
        markdown: !!(row & 4096), debugFailed: !!(row & 8192),
      };
    },
  };
}

// Matches arrive in document order, so even a replace-all with thousands of
// hits in one cell copies each unchanged slice just once.
export function replaceMatches(sources, matches, replacement) {
  const result = new Map(sources.map(({key, source}) => [key, source]));
  let current, source, parts, offset;
  function finish() {
    if (parts) result.set(current, parts.concat(source.slice(offset)).join(''));
  }
  for (const {key, from, to, insert, parts:ranges} of matches) {
    if (!parts || current !== key) {
      finish();
      current = key;
      source = result.get(key);
      parts = [];
      offset = 0;
    }
    parts.push(source.slice(offset, from));
    if (ranges) {
      for (let i=0; i<ranges.length; i+=3) {
        const text = ranges[i] ? replacement : source;
        parts.push(text.slice(ranges[i+1], ranges[i+2]));
      }
    } else parts.push(insert);
    offset = to;
  }
  finish();
  return result;
}

// Compiler offsets and displayed columns are both UTF-8 bytes. Walk the
// cell once even if tests arrive out of order or several share a location.
export function testLocations(source, bodyStart, tests) {
  const locations = new Map();
  if (!tests.length) return locations;
  const bytes = new TextEncoder().encode(source);
  const offsets = new Set();
  const offset = test => Math.min(bytes.length, Math.max(0, test.start - (test.scope === 'source' ? bodyStart : 0)));
  for (const test of tests) if (test.start != null) offsets.add(offset(test));
  const positions = new Map();
  let line = 1, start = 0;
  for (let i = 0; i <= bytes.length; ++i) {
    if (offsets.has(i)) positions.set(i, {line, column: i - start + 1});
    if (bytes[i] === 10) { ++line; start = i + 1; }
  }
  for (const test of tests) if (test.start != null) locations.set(test, positions.get(offset(test)));
  return locations;
}
