import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CompilerSlot, disposition} from '../web/compiler/compiler-service.mjs';
import {checkPatch, matchesBundle, protocol} from '../web/compiler/compiler-wire.mjs';
import {DocumentSession} from '../web/compiler/document-session.mjs';

const build='0'.repeat(64);
const initial={protocol,session:'s',notebook:'n',generation:1,epoch:2,job:3,parent:0,base:0,target:4,input:5,build};
const next={...initial,job:6,input:7,parent:3,base:4};
test('only a verified build may open an epoch, and each patch names the acknowledged operation and revision',()=>{
  const module=new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0));
  const open={ticket:initial,request:{},module,compilerDigest:build};
  checkPatch(open);
  assert.throws(()=>checkPatch({...open,compilerDigest:'1'.repeat(64)}),/build/);
  assert.throws(()=>checkPatch({...open,ticket:{...initial,protocol:protocol+1}}),/request/);
  assert.throws(()=>checkPatch({...open,ticket:{...initial,generation:-1}}),/request/);
  checkPatch({ticket:next,request:{}},initial);
  for (const patch of [{parent:0},{base:0},{build:'other'},{notebook:'other'},{session:'other'},{generation:2},{epoch:3},{job:3}]) {
    assert.throws(()=>checkPatch({ticket:{...next,...patch},request:{}},initial));
    assert.notEqual(disposition(next,{...next,...patch}),'current');
  }
  assert.equal(disposition(next,initial),'stale');
  assert.equal(disposition(next,next),'current');
});

test('a package continuation only matches the original prompt or its cold replacement',()=>{
  const pending={url:'https://example.invalid/a',token:'one'};
  const bundle={...pending,from:next,bytes:Uint8Array.of(1)};
  assert(matchesBundle(next,bundle,pending));
  for (const change of [{token:'other'},{url:'bad'},{bytes:[]},{from:initial}])
    assert(!matchesBundle(next,{...bundle,...change},pending));
  assert(!matchesBundle(next,bundle));
  const resumed={...next,epoch:3,base:0,parent:0,resume:pending.token,packageURL:pending.url};
  assert(matchesBundle(resumed,bundle));
  assert(!matchesBundle({...resumed,generation:2},bundle));
  assert(!matchesBundle({...resumed,epoch:4},bundle));
  assert(!matchesBundle(resumed,{...bundle,token:'stale'}));
  assert(!matchesBundle(resumed,{...bundle,url:'other'}));
  assert(!matchesBundle({...resumed,job:7},bundle));
});

class Worker {
  postMessage(message) { this.last=message; }
  terminate() { this.dead=true; }
  answer(data,ticket=this.last.ticket) { this.onmessage({data:{...data,ticket}}); }
}
const session = slot => new DocumentSession(new ArrayBuffer(1),Worker,slot);

test('a delayed duplicate delivered to the new listener cannot complete or pause its successor',async()=>{
  const doc=session(), first=doc.request({source:'one'});
  const ticket=doc.worker.last.ticket;
  doc.worker.answer({result:{answer:1}});
  assert.equal((await first).answer,1);
  const second=doc.request({source:'two'});
  doc.worker.answer({packageDownloading:true},ticket);
  doc.worker.answer({result:{answer:99}},ticket);
  assert.equal(doc.waiting,false);
  doc.worker.answer({result:{answer:2}});
  assert.equal((await second).answer,2);
  const broken=doc.request({source:'three'}), worker=doc.worker;
  worker.answer({result:{answer:3}},{...worker.last.ticket,input:1});
  await assert.rejects(broken,{compilerLost:true});
  assert(worker.dead);
});

test('timeout revokes the worker and fails the newest queued intent without automatic replay',async()=>{
  const doc=session(), first=doc.request({source:'one'},{timeout:5});
  const worker=doc.worker, second=doc.request({source:'two'},{queue:true});
  await Promise.all([first,second].map(p=>assert.rejects(p,{name:'TimeoutError',compilerLost:true})));
  assert(worker.dead);
  assert.equal(doc.worker,null);
  assert.deepEqual(doc.slot.handles,{resident:0,running:0,waiting:0});
});

test('a waiting automatic intent keeps its queue position when superseded, even under manual pressure',async()=>{
  const slot=new CompilerSlot(), [a,b,c,d]=Array.from({length:4},()=>session(slot));
  const start=a.request({}), replaced=b.request({source:'old'},{queue:true});
  const manual=c.request({}), last=d.request({}), newest=b.request({source:'new'},{queue:true});
  await assert.rejects(replaced,{name:'AbortError'});
  assert.deepEqual(slot.handles,{resident:1,running:1,waiting:3});
  a.worker.answer({result:{}});
  c.worker.answer({result:{}});
  assert.equal(b.worker.last.request.source,'new');
  b.worker.answer({result:{}});
  d.worker.answer({result:{}});
  await Promise.all([start,manual,newest,last]);
  for (const doc of [a,b,c,d]) doc.stop();
  assert.equal(slot.switches,3);
  assert.deepEqual(slot.handles,{resident:0,running:0,waiting:0});
});

test('an idle crash releases the completed snapshot and the next request starts from an empty base',async()=>{
  const doc=session(), first=doc.request({source:'one'});
  const worker=doc.worker;
  worker.answer({result:{}});
  await first;
  assert.equal(worker.onmessage,null);
  worker.onerror({message:'worker lost'});
  assert(worker.dead);
  const second=doc.request({source:'two'});
  assert.equal(doc.worker.last.ticket.base,0);
  assert.equal(doc.worker.last.ticket.parent,0);
  doc.worker.answer({result:{}});
  await second;
  doc.stop();
});

test('a different blob cannot claim a mounted digest and silently read the prior bytes',async()=>{
  const {sha256}=await import('../web/storage/offline-cache.mjs');
  const doc=session(), blob=new Blob(['bytes']), hash=await sha256(await blob.arrayBuffer());
  const read=file=>doc.request({files:[{path:'/workspace/input.bin',blob:file,sha256:hash}]});
  const initial=read(blob);
  doc.worker.answer({result:{}});
  await initial;
  const same=read(blob);
  assert.equal(doc.worker.last.workspace.put.length,0);
  doc.worker.answer({result:{}});
  await same;
  const worker=doc.worker, prepared=worker.last;
  await assert.rejects(read(new Blob(['wrong'])),/Attachment hash mismatch/);
  assert.equal(worker.last,prepared);
  assert(worker.dead);
});
