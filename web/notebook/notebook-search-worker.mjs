// Keep potentially expensive ECMAScript regex matching in a disposable
// worker. Install the handler before loading the asynchronous Wasm module.
const editor = import('../ports/roc.mjs');
self.onmessage = async ({data}) => {
  try {
    const {cells} = await editor;
    self.postMessage(search(data, cells));
  } catch (error) { self.postMessage({error:error.message}); }
};

function offsets(text) {
  const bytes = new Uint32Array(text.length + 1);
  for (let i=0; i<text.length; i++) {
    const cp = text.codePointAt(i);
    if (cp > 0xffff) {
      bytes[i+2] = bytes[i] + 4;
      bytes[++i] = 0xffffffff;
    } else {
      if (cp >= 0xd800 && cp <= 0xdfff) throw Error('Invalid Unicode text.');
      bytes[i+1] = bytes[i] + (cp < 128 ? 1 : cp < 2048 ? 2 : 3);
    }
  }
  return bytes;
}

function byteLength(bytes, start, end) {
  if (end >= bytes.length || bytes[start] === 0xffffffff || bytes[end] === 0xffffffff)
    throw Error('The match splits a Unicode character.');
  return bytes[end] - bytes[start];
}

// Tokenize the ECMAScript replacement dialect once. Native capture indices
// preserve lookaround context, including matches outside the matched range.
function substitutions(text, indices) {
  const tokens = [];
  const pattern = /\$(\$|&|`|'|<|\d{1,2})/g;
  let offset = 0, named = !!indices.groups, match;
  while ((match = pattern.exec(text))) {
    const {1:key,index} = match;
    if (key === '<') {
      if (!named) continue;
      // Never rescan the same unterminated suffix for each later $<.
      const end = text.indexOf('>',pattern.lastIndex);
      if (end < 0) { named = false; continue; }
      pattern.lastIndex = end + 1;
    }
    if (index > offset) tokens.push([offset,index]);
    offset = pattern.lastIndex;
    if (key === '$') tokens.push([index,index+1]);
    else if (key === '&') tokens.push(0);
    else if (key === '`' || key === "'") tokens.push(key);
    else if (key === '<') tokens.push({name:text.slice(index+2,offset-1)});
    else if (+key && +key < indices.length) tokens.push(+key);
    else if (key.length === 2 && +key[0] && +key[0] < indices.length) {
      tokens.push(+key[0]);
      offset--;
    } else tokens.push([index,offset]);
  }
  if (offset < text.length) tokens.push([offset,text.length]);
  return tokens;
}

function search({sources,query,caseSensitive,regex,replacement=''}, cells) {
  if (!query) return {matches:[]};
  const [limit, budget] = cells(111,0);
  const tooLarge = 'Replacement exceeds the 256 KiB notebook limit.';
  if (replacement.length > budget) throw Error(tooLarge);
  const template = offsets(replacement), matches = [], plan = [111,3,0];
  let tokens = regex ? null : [[0,replacement.length]];
  let parts = 0;

  function record({key,source}, bytes, indices) {
    if (matches.length >= limit) throw Error(`Too many matches. Narrow your search (limit: ${limit.toLocaleString('en-US')}).`);
    const [from,to] = indices[0];
    tokens ??= substitutions(replacement,indices);
    parts += tokens.length;
    if (parts > budget) throw Error('Too many replacement parts. Narrow your search.');
    plan.push(byteLength(bytes,from,to),tokens.length);
    for (const token of tokens) {
      const literal = Array.isArray(token);
      const [start,end] = literal ? token : token === '`' ? [0,from] : token === "'" ? [to,source.length]
        : (typeof token === 'number' ? indices[token] : indices.groups[token.name]) ?? [0,0];
      plan.push(+literal,start,end,byteLength(literal ? template : bytes,start,end));
    }
    matches.push({key,from,to});
  }

  // Unicode case folding follows the existing /iu dialect. A single KMP
  // table suffices for every cell of an exact or ASCII literal search.
  const ascii = !regex && !caseSensitive && !/[^\x00-\x7f]/.test(query) && sources.every(c=>!(/[^\x00-\x7f]/.test(c.source)));
  if (!regex && (caseSensitive || ascii)) {
    if (!query.isWellFormed()) throw Error('Invalid Unicode query.');
    const words = [111,2,query.length];
    const append = text => {
      for (let i=0; i<text.length; i++) {
        const unit = text.charCodeAt(i);
        words.push(ascii && unit >= 65 && unit <= 90 ? unit+32 : unit);
      }
    };
    append(query);
    for (const {source} of sources) { append(source); words.push(65536); }
    const hits = cells(words);
    let next = 0, base = 0;
    for (const cell of sources) {
      const bytes = offsets(cell.source);
      plan[2] += bytes.at(-1);
      while (hits[next] < base + cell.source.length) {
        const start = hits[next++] - base;
        record(cell,bytes,[[start,start+query.length]]);
      }
      base += cell.source.length + 1;
    }
  } else {
    const pattern = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const re = new RegExp(pattern,caseSensitive?'dgu':'dgiu');
    for (const cell of sources) {
      const bytes = offsets(cell.source);
      plan[2] += bytes.at(-1);
      for (const hit of cell.source.matchAll(re)) record(cell,bytes,hit.indices);
    }
  }
  if (!matches.length) return {matches};
  const accepted = cells(plan);
  if (!accepted.length) throw Error(tooLarge);
  let at = 1;
  for (const match of matches) {
    const count = accepted[at++];
    match.parts = accepted.slice(at,at+count*3);
    at += count*3;
    match.single = !!accepted[at++];
    match.length = 0;
    for (let i=0; i<match.parts.length; i+=3) match.length += match.parts[i+2] - match.parts[i+1];
  }
  return {matches};
}
