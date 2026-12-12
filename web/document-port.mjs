// Browser handles for Document.roc. Keep immutable CodeMirror Text snapshots
// until a consumer actually needs a v1 string (save, compiler, export).
import {cells} from './roc.mjs';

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
export function sourceLength(record, name) {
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
