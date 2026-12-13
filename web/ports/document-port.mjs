// Browser handles for Document.roc. Keep immutable CodeMirror Text snapshots
// until a consumer actually needs a v1 string (save, compiler, export).
import {cells} from './roc.mjs';
import {trimAttachmentHistory} from '../files/attachments.mjs';

const names = [null, null, 'editorSelection', 'outputs', 'source', 'editorSelection',
  'preamble', 'headerSelection', 'inputValues', 'title', 'cells', 'files',
  'attachments', 'headerExpanded', 'serverFile', 'metadata'];

export const copyRecord = record => Object.defineProperties({}, Object.getOwnPropertyDescriptors(record));
export function project(record, slots, payload) {
  const next = copyRecord(record);
  let target = next;
  for (let i=0; i<slots.length; i++) {
    const slot = slots[i];
    if (slot === 1) {
      const index = slots[++i];
      next.cells = record.cells.slice();
      target = next.cells[index] = copyRecord(record.cells[index]);
      if (payload.source !== undefined) install(target, 'source', payload.source);
    } else {
      const name = names[slot];
      if (!name) throw new Error('Unknown notebook field');
      if (slot === 3) target.outputs = [];
      else if (Object.hasOwn(payload, name)) install(target, name, payload[name]);
    }
  }
  return next;
}
function install(target, name, value) {
  if (value === undefined) { delete target[name]; return; }
  const descriptor = value?.read ? {get:value.read} : {value, writable:true};
  Object.defineProperty(target, name, {configurable:true, enumerable:true, ...descriptor});
}

// Validate before the U32 port can truncate fractional or wrapped offsets.
// A tree is usable only with the selection and range facts we preflighted.
const snapshots = new WeakMap();
export function editBatch(record, field, source, positions) {
  if (typeof source!=='string') {
    if (!snapshots.has(source) || snapshots.get(source)!==positions)
      throw new Error('Unrecognized editor snapshot or selection.');
    return source.words;
  }
  const main = positions?.main ?? 0, ranges = positions?.ranges ?? [{anchor:0,head:0}];
  if (!Array.isArray(ranges) || ranges.length>65536 || !Number.isInteger(main) || main<0 || main>=ranges.length) return [];
  const length = (record[field] ?? '').length;
  const words = [length,source.length,1,main,0,length,source.length,+source.isWellFormed()];
  for (const {anchor,head} of ranges) {
    if (!boundary(source,anchor) || !boundary(source,head)) return [];
    words.push(anchor,head);
  }
  return words;
}

// A parallel, persistent Text has one two-unit row per surface newline.
// LF-only cells need no index. CM's own line tree locates the changed rows,
// so editing the first character does not shift every later CRLF offset.
const endings = {L:'\n', R:'\r', C:'\r\n'};
export function lineEndings(source, Text) {
  if (!source.includes('\r')) return null;
  const rows = Array.from(source.matchAll(/\r\n?|\n/g), ([line])=>line==='\n'?'L':line==='\r'?'R':'C');
  return {Text, convention:rows[0], tree:Text.of([...rows,''])};
}
function shiftEndings(index, before, changes) {
  if (!index) return null;
  const {Text, convention} = index;
  let {tree} = index, shift = 0;
  changes.iterChanges((from,to,_start,_end,insert)=>{
    const row = before.lineAt(from).number-1;
    const removed = before.lineAt(to).number-1-row, added = insert.lines-1;
    if (!removed && !added) return;
    const at = (row+shift)*2;
    const newRows = Text.of([...Array(added).fill(convention),'']);
    tree = tree.replace(at, at+removed*2, newRows);
    shift += added-removed;
  });
  return {Text, convention, tree};
}
function boundary(doc, at) {
  if (!Number.isInteger(at) || at<0 || at>doc.length) return false;
  if (at===0 || at===doc.length) return true;
  const pair=typeof doc==='string' ? doc.slice(at-1,at+1) : doc.sliceString(at-1,at+1);
  return !(/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(pair));
}
export function ranges(before, after, changes, positions) {
  const main=positions.main ?? 0;
  if (!Number.isInteger(main) || main<0 || main>=positions.ranges.length || positions.ranges.length>65536) return [];
  const words=[before.length,after.length,0,main];
  changes.iterChanges((from,to,_start,_end,insert)=>{
    words[2]++;
    words.push(from,to,insert.length,+(boundary(before,from) && boundary(before,to)
      && insert.length<=4194304 && insert.toString().isWellFormed()));
  });
  for (const {anchor,head} of positions.ranges) {
    if (!boundary(after,anchor) || !boundary(after,head)) return [];
    words.push(anchor,head);
  }
  return words;
}
export const admissible = words => cells([110,...words])[0]===1;
// Bind the accepted tree to its exact v1 field. Comparing getter identity
// avoids flattening the old document for each edit. A new binding after undo
// or remount can compare strings once, even if the text has mixed endings.
export function matchesBase(record, name, base) {
  const field = Object.getOwnPropertyDescriptor(record,name);
  return base.read ? field?.get === base.read : (record[name] ?? '') === base.initial;
}

const lengths = new WeakMap();
function sourceLength(record, name) {
  const getter = Object.getOwnPropertyDescriptor(record,name)?.get;
  return lengths.get(getter) ?? record[name]?.length ?? 0;
}

function lazyText(doc, index) {
  let text;
  function read() {
    if (text!==undefined) return text;
    if (!index) return text = doc.toString();
    const rows = index.tree.toString(), parts=[];
    let i=0;
    for (const chunk of doc) parts.push(chunk==='\n' ? endings[rows[i++ * 2]] : chunk);
    return text = parts.join('');
  }
  lengths.set(read,doc.length + (index ? doc.lines-1 : 0));
  return read;
}
export function editorSnapshot(base, before, doc, changes, positions) {
  if (before !== base.doc) throw new Error('The editor base changed.');
  const words = ranges(before,doc,changes,positions);
  if (!admissible(words)) throw new Error('Invalid edit range or size.');
  const index = shiftEndings(base.index,before,changes);
  const read = lazyText(doc,index);
  const snapshot=Object.freeze({read,words:Object.freeze(words),base,next:{read,doc,index}});
  snapshots.set(snapshot,positions);
  return snapshot;
}

// Document.revise returns a packed timeline [pastCount, ...past, ...future]
// with each side newest first. The port keeps only the referenced handles.
// Each handle owns one immutable record, its widget generation and a lazy
// estimate of serialized size. Blob contents are accounted for separately.
const TRIM = 12, HISTORY = 112, REMEMBER = 1, FORGET = 5;
export class SnapshotHistory {
  #versions = new Map();
  #timeline = [0];
  #handle = 0;

  get count() { return this.#timeline[0]; }
  get past() {
    return this.#timeline.slice(1, 1 + this.count).reverse().map(id => this.#versions.get(id).record);
  }
  get records() { return Array.from(this.#versions.values(), entry => entry.record); }

  peek(redo) {
    return this.#versions.get(this.#timeline[redo ? 1 + this.count : 1])?.record;
  }

  #revise(action, value) {
    const [selected, ...timeline] = cells([HISTORY, action, value, ...this.#timeline]);
    const restored = this.#versions.get(selected);
    this.#timeline = timeline;
    const live = new Set(timeline.slice(1));
    for (const id of this.#versions.keys()) if (!live.has(id)) this.#versions.delete(id);
    return restored;
  }

  apply(action, record, epoch) {
    do { this.#handle = (this.#handle + 1) >>> 0 || 1; } while (this.#versions.has(this.#handle));
    this.#versions.set(this.#handle, {record, epoch});
    return this.#revise(action, this.#handle);
  }

  remember(record, epoch) {
    this.apply(REMEMBER, record, epoch);
    const sizes = [TRIM];
    for (let i = this.count; i > 0; i--) {
      const entry = this.#versions.get(this.#timeline[i]);
      sizes.push(entry.size ??= historySize(entry.record));
    }
    const [drop] = cells(sizes);
    if (drop) this.#revise(FORGET, drop);
  }

  trimAttachments(current) {
    const retained = this.past;
    trimAttachmentHistory(retained, current);
    if (retained.length < this.count) this.#revise(FORGET, this.count - retained.length);
  }
}

// Bound JSON escaping without materializing CodeMirror trees. Reading
// descriptors preserves the lazy source fields while metadata is counted.
function historySize(record) {
  const metadata = copyRecord(record);
  let units = sourceLength(record, 'source') + sourceLength(record, 'preamble');
  delete metadata.source;
  delete metadata.preamble;
  metadata.cells = record.cells.map(cell => {
    units += sourceLength(cell, 'source');
    const copy = copyRecord(cell);
    delete copy.source;
    return copy;
  });
  return Math.min(0xffffffff, JSON.stringify(metadata).length + 6 * units + 16 * (metadata.cells.length + 2));
}
