import {test} from 'node:test';
import assert from 'node:assert/strict';
import {byText, descendingByNumber} from '../web/shared/ordering.mjs';
import {DraftStore} from '../web/storage/edit-store.mjs';
import {replaceMatches} from '../web/notebook/notebook-search.mjs';
import {indexResults, testLocations} from '../web/notebook/edit-cells.mjs';

const sizes = [0, 1, 6, 7, 128, 512, 2048];

test('project paths match UTF-16 order with linear key reads, including ties and deep prefixes', () => {
  const pieces = ['', '\0', 'a', '猫', '📝', '\uE000', '/', 'ab', 'a\0'];
  for (const n of sizes) {
    const entries = Array.from({length: n}, (_, i) => ({
      key: pieces[i % pieces.length] + pieces[(i * 53 % 97) % pieces.length], i,
    }));
    const expected = entries.slice().sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    let reads = 0;
    assert.deepEqual(byText(entries, item => { ++reads; return item.key; }), expected);
    assert.ok(reads <= entries.reduce((total, item) => total + 2 * item.key.length + 1, 0));
  }
  const prefix = 'nested/'.repeat(2000);
  assert.deepEqual(byText([prefix+'x', prefix]), [prefix, prefix+'x']);
});

test('drafts keep stable newest-first order in a fixed number of passes and skip hidden entries', async () => {
  const timestamps = [-1, -0, 0, 0.5, -1.5, 8640000000000000, -8640000000000000, 1729324567890];
  for (const n of sizes) {
    const records = Array.from({length:n}, (_, i) => ({
      id: String(i), updatedAt: i % 3 ? timestamps[i % timestamps.length] : (i * 2347 % 3571),
      _hiddenFromRecents: i % 13 === 0,
    }));
    const expected = records.slice().sort((a,b) => b.updatedAt - a.updatedAt);
    let reads = 0;
    assert.deepEqual(descendingByNumber(records, r => { ++reads; return r.updatedAt; }), expected);
    assert.ok(reads <= n * 8);
    const store = new DraftStore('test');
    store.transact = async () => records;
    assert.deepEqual(await store.list(), expected.filter(r => !r._hiddenFromRecents));
  }
});

test('each result stream is indexed once and grouped in transcript order', () => {
  for (const n of sizes) {
    let reads = 0;
    const items = Array.from({length: n}, (_, i) => ({
      get root() { ++reads; return String(i); },
      get name() { ++reads; return String(i); },
      get cell() { ++reads; return i >> 1; },
    }));
    const indexed = indexResults({values:items, definitions:items, root_errors:items, tests:items},
      items, {snapshots:items, events:items});
    for (let i = 0; i < n; ++i) {
      for (const field of ['values','definitions','errors']) assert.equal(indexed[field].get(String(i)), items[i]);
      for (const field of ['tests','events','snapshots','debug']) assert.equal(indexed[field].get(i >> 1)[i % 2], items[i]);
    }
    assert.ok(reads <= 10 * n);
  }
});

test('out-of-order and repeated test offsets use UTF-8 byte columns', () => {
  const tests = [{scope:'source', start:18}, {start:4}, {start:8}, {}, {start:5}];
  const positions = testLocations('📝\n猫x', 10, tests);
  assert.deepEqual(tests.map(t => positions.get(t)), [
    {line:2,column:4}, {line:1,column:5}, {line:2,column:4}, undefined, {line:2,column:1},
  ]);
});

test('bulk replacement handles zero-width hits, multiple cells and source mode', () => {
  const matches = Array.from({length:10000}, (_,i) => ({key:'a',from:i,to:i+1,parts:[1,0,1]}));
  matches.push({key:'b',from:1,to:1,parts:[1,1,2]});
  const sources = [{key:'a',source:'x'.repeat(10000)}, {key:'b',source:'12'}, {key:'c',source:'keep'}];
  assert.deepEqual([...replaceMatches(sources,matches,'猫-').values()], ['猫'.repeat(10000),'1-2','keep']);
  assert.equal(replaceMatches([{key:null,source:'12'}],[{key:null,from:0,to:2,parts:[]}],'').get(null),'');
});

test('many fenced Roc snippets share one Markdown byte index across Unicode text', async () => {
  const {syntaxSpans} = await import('../web/editor/roc-highlighting.mjs');
  const prefix = '🐦 猫\n```roc\n', block = prefix + 'x\n```\n';
  const first = new TextEncoder().encode(prefix).length;
  const stride = new TextEncoder().encode(block).length;
  const facts = {tokens:[{start:0, end:1, tag:'LowerIdent'}]};
  const blocks = Array.from({length:2048}, (_, i) => ({
    kind:'fence', info:'roc', facts, body_start:first + i*stride, body_end:first + i*stride + 2,
  }));
  const spans = syntaxSpans(block.repeat(blocks.length), 'markdown', {blocks});
  assert.deepEqual(spans, blocks.map((_, i) => {
    const from = prefix.length + i * block.length;
    return {from, to:from+1, kind:'variable'};
  }));
});
