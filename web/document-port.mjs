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

function selectionWords(positions) {
  return positions?.ranges.flatMap(({anchor,head}) => [anchor,head]) ?? [0,0];
}
export function replacement(before, source, positions) {
  return [before.length, source.length, 1, positions?.main ?? 0,
    0, before.length, source.length, +source.isWellFormed(), ...selectionWords(positions)];
}

// CM counts one UTF-16 unit per newline. Only CR and CRLF need entries.
// Positions in this table belong to a particular immutable editor tree.
export function lineEndings(source) {
  const endings = [];
  let extra = 0;
  for (const match of source.matchAll(/\r\n?/g)) {
    endings.push({at:match.index-extra, raw:match[0]});
    extra += match[0].length-1;
  }
  return endings;
}
function shiftEndings(endings, changes) {
  if (!endings.length) return endings;
  let i=0, shift=0;
  const result=[];
  for (let j=4;j<4+changes[2]*4;j+=4) {
    const from=changes[j], to=changes[j+1];
    while (i<endings.length && endings[i].at<from) {
      const {at,raw}=endings[i++]; result.push({at:at+shift,raw});
    }
    while (i<endings.length && endings[i].at<to) i++;
    shift+=changes[j+2]-(to-from);
  }
  for (;i<endings.length;i++) result.push({at:endings[i].at+shift,raw:endings[i].raw});
  return result;
}
function boundary(doc, at) {
  if (at===0 || at===doc.length) return true;
  const pair=doc.sliceString(at-1,at+1);
  return !(/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(pair));
}
export function ranges(before, after, changes, positions) {
  const words=[before.length,after.length,0,positions.main ?? 0];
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
export function editorSnapshot(doc, previous, words) {
  const endings=shiftEndings(previous,words);
  let text;
  function read() {
    if (text!==undefined) return text;
    const normalized=doc.toString();
    if (!endings.length) return text=normalized;
    let from=0;
    const parts=[];
    for (const {at,raw} of endings) {
      parts.push(normalized.slice(from,at),raw);
      from=at+1;
    }
    parts.push(normalized.slice(from));
    return text=parts.join('');
  }
  return {read,words,endings};
}
