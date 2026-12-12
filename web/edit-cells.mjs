import { cells as cellPlan } from './roc.mjs';
import { makeCell } from './edit-model.mjs';

// site/Cells.roc owns positions, structural edits and clipboard policy.
// The host keeps keys and content local. Zero means no key in a selection.
const RECONCILE = 0, SELECT = 1, UP = 2, DOWN = 3, ALL = 4;
const INSERT = 5, REORDER = 6, MERGE = 7, COLLAPSE = 8;
const PASTE = 9, VALIDATE = 10, FITS = 11;
export class CellSelection {
  constructor() {
    this.keys = []; this.positions = new Map(); this.anchor = null; this.focus = null;
    this.mode = 'cells'; this.first = this.past = 0;
  }
  position(key) { return this.positions.get(key) ?? 0; }
  apply(action, value = 0, extend = false) {
    const result = cellPlan(action, this.keys.length, this.position(this.anchor), this.position(this.focus), value, +extend);
    if (!result.length) return;
    const [anchor, focus, first, past] = result;
    this.anchor = this.keys[anchor - 1] ?? null; this.focus = this.keys[focus - 1] ?? null;
    this.first = first; this.past = past;
    if (action !== RECONCILE) this.mode = 'cells';
  }
  reconcile(keys) {
    const previous = this.position(this.focus);
    this.keys = keys;
    this.positions = new Map(keys.map((key, index) => [key, index + 1]));
    this.apply(RECONCILE, previous);
  }
  select(key, extend = false) { this.apply(SELECT, this.position(key), extend); }
  move(delta, extend = false) { this.apply(delta < 0 ? UP : DOWN, Math.abs(delta), extend); }
  get selected() { return this.keys.slice(this.first, this.past); }
  all() { this.apply(ALL); }
}

const kindCode = cell => cell?.kind === 'code' ? 1 : cell?.kind === 'markdown' ? 2 : 0;
export function insertionIndex(cells, visiblePosition) {
  return cellPlan([INSERT, visiblePosition, ...cells.map(kindCode)])[0];
}
export function reorderCells(cells, start, width, down) {
  const order = cellPlan([REORDER, start, width, +down, ...cells.map(kindCode)]);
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

export function commentFinalExpression(source, facts) {
  const last = facts.statements.at(-1);
  // Preserve definitions and incomplete source; do not guess at parser recovery.
  if (facts.errors.length || last?.kind !== 'expr') return source;
  const bytes = new TextEncoder().encode(source), decoder = new TextDecoder('utf-8', {ignoreBOM:true});
  const before = decoder.decode(bytes.subarray(0, last.start));
  const expression = decoder.decode(bytes.subarray(last.start, last.end));
  const after = decoder.decode(bytes.subarray(last.end));
  return before + expression.split('\n').map(line => `# ${line}`).join('\n') + after;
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

// Matches arrive in document order, so even a replace-all with thousands of
// hits in one cell copies each unchanged slice just once.
export function replaceMatches(sources, matches) {
  const result = new Map(sources.map(({key, source}) => [key, source]));
  let current, source, parts, offset;
  function finish() {
    if (parts) result.set(current, parts.concat(source.slice(offset)).join(''));
  }
  for (const {key, from, to, insert} of matches) {
    if (!parts || current !== key) {
      finish();
      current = key;
      source = result.get(key);
      parts = [];
      offset = 0;
    }
    parts.push(source.slice(offset, from), insert);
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
