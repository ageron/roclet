import {test} from 'node:test';
import assert from 'node:assert/strict';
import {files, canExport, diskChange, reuseFile, acceptsValue, utf16Positions} from '../web/ports/roc.mjs';
import {inputModule} from '../web/notebook/input-values.mjs';

test('Roc results survive later allocations and growth of the WASM memory', () => {
  const encode = text => new TextEncoder().encode(text);
  const first = utf16Positions(encode('a🙂猫'));
  const large = 'x🌱'.repeat(50000);
  const map = utf16Positions(encode(large));
  assert.equal(map.length, 250001);
  assert.equal(map.at(-1), large.length);
  for (let i=0; i<100; i++) {
    assert.equal(files.downloadName('🌱.roc'), '__.roc');
    assert.equal(files.kind('A.MD'), 'markdown');
    assert.equal(files.gist(''), '');
  }
  assert.deepEqual([...first], [0,1,1,1,1,3,3,3,4]);
  assert.equal(map.at(-1), large.length);
});

test('only a clean, still-bound notebook can reload a change from disk', () => {
  for (const same of [true,false]) for (const changed of [true,false]) for (const clean of [true,false]) {
    const expected = !same || !changed ? 'ignore' : clean ? 'reload' : 'conflict';
    assert.equal(diskChange(same, changed, clean), expected);
  }
  const file = {format:'markdown'};
  assert.ok(reuseFile(false, file, 'markdown'));
  assert.ok(!reuseFile(true, file, 'markdown'));
  assert.ok(!reuseFile(false, file, 'roc'));
  assert.ok(!reuseFile(false, null, 'markdown'));
  assert.ok(canExport('markdown','diagnostic'));
  assert.ok(!canExport('roc','diagnostic'));
  assert.ok(canExport('roc','ok'));
});

test('widget values retain precision across the JS/Roc boundary', () => {
  const config = {min:-1, max:1, step:0.1, default:0};
  for (const n of [-1, -0, 0.125, 1]) assert.ok(acceptsValue(config, n));
  for (const n of [-Infinity, 1 + Number.EPSILON, Infinity, NaN, '0', null]) assert.ok(!acceptsValue(config, n));
  assert.ok(!acceptsValue({...config, step:0}, 0));
  const values = Object.fromEntries(Array.from({length:128}, (_,i) => ['control'+i, i]));
  const {content} = inputModule(values);
  assert.equal(content.match(/if key ==/g).length, 128);
  assert.equal(content.match(/ }/g).length, 256);
  assert.ok(inputModule({}).content.includes('get = |_key, default| default'));
});
