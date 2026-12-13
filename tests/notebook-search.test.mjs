import {test} from 'node:test';
import assert from 'node:assert/strict';
import {replaceMatches} from '../web/notebook/notebook-search.mjs';

let reply;
globalThis.self = {postMessage:value=>{ reply=value; }};
await import('../web/notebook/notebook-search-worker.mjs');
async function search(source, query, replacement, options={}) {
  const sources = [{key:'a',source}];
  reply = null;
  await self.onmessage({data:{sources, query, replacement, regex:true, caseSensitive:true, ...options}});
  assert(reply);
  return reply;
}

test('capture offsets preserve ECMAScript replacement semantics without transferring expanded strings', async()=>{
  for (const [source,query,replacement] of [
    ['Cat cat cat. 12','(c)(at)','$2-$1-$$'], ['Cat cat cat. 12','(?=cat)','*'],
    ['Cat cat cat. 12','(?<= )12','[$&]'], ['ab','a|ab','*'],
    ['🙂猫𝄞','(?=.)','<$`:$\'>'], ['abc','(a)(?<second>b)?','$$$<second>/$<absent>/$&/$01/$20/$3'],
    ['a b','(?<first>a)|(b)','$<first>$1$2'], ['a$1b','(a)','$<$1>'], ['αβ','(?<=(α))β','$1'],
  ]) {
    const {matches} = await search(source,query,replacement,{caseSensitive:false});
    assert(matches.length);
    assert(matches.every(hit=>!Object.hasOwn(hit,'insert')));
    assert.equal(replaceMatches([{key:'a',source}],matches,replacement).get('a'),
      source.replace(new RegExp(query,'giu'),replacement));
  }
  assert.match((await search('abc','[','')).error,/invalid/i);
});

test('literal search handles overlapping prefixes, case folding, special characters and separate cells', async()=>{
  for (const [text,query] of [['aaaabaaaaab','aaab'],['ab AB Ab','ab'],['🙂+🙂','+'],['Kk','k'],['Σσς','σ']]) {
    const {matches} = await search(text,query,'$&',{regex:false,caseSensitive:false});
    const expected = text.replace(new RegExp(query==='+'?'\\+':query,'giu'),()=>'$&');
    assert.equal(replaceMatches([{key:'a',source:text}],matches,'$&').get('a'),expected);
  }
  const sources=[{key:'a',source:'xyz'}, {key:'b',source:'abc'}, {key:'c',source:'zabc'}];
  assert.deepEqual((await search('', 'za', '', {sources,regex:false})).matches.map(m=>m.key),['c']);
});

test('indexed plans reject oversized replacements before expansion, counting UTF-8 and untouched bytes', async()=>{
  for (const n of [256,512,1024,2048,4096]) {
    const source='a'.repeat(n), size=n*(n-1)/2;
    for (const replacement of ['$`',"$'"]) {
      const {matches,error}=await search(source,'a',replacement);
      if (size>256*1024) {assert.match(error,/256 KiB/);assert.equal(matches,undefined);}
      else {
        assert.equal(matches.length,n);
        assert.equal(matches.reduce((total,match)=>total+match.length,0),size);
        assert.equal(replaceMatches([{key:'a',source}],matches,replacement).get('a').length,size);
      }
    }
  }
  const source='x'.repeat(256*1024-4)+'a';
  assert.equal((await search(source,'a','🙂')).matches.length,1);
  assert.match((await search(source,'a','🙂x')).error,/256 KiB/);
  assert.match((await search('a','a','🙂',{sources:[{key:'a',source:'a'},{key:'b',source:'x'.repeat(256*1024)}]})).error,/256 KiB/);
  assert.match((await search('a'.repeat(10001),'a','',{regex:false})).error,/10,000/);
});

test('an unterminated named reference preserves later dollar substitutions',async()=>{
  const source='a', replacement='$<name>:'+('$<'.repeat(64*1024))+'$1';
  const {matches}=await search(source,'(?<name>a)',replacement);
  assert.equal(matches[0].parts.length,9);
  assert.equal(replaceMatches([{key:'a',source}],matches,replacement).get('a'),'a:'+('$<'.repeat(64*1024))+'a');
});
