import {test} from 'node:test';
import assert from 'node:assert/strict';
import {packageDialog} from '../web/packages/package-dialog.mjs';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
const settled=promise=>promise.then(value=>({value}),error=>({error}));
function fakeDocument(){
  const nodes=new Map();
  for(const id of ['package-dialog','package-file','package-load','package-status','package-download','package-url','package-needed','package-error']){
    const node=new EventTarget();Object.assign(node,{value:'',textContent:'',disabled:false,files:[]});nodes.set(id,node);
  }
  const dialog=nodes.get('package-dialog');dialog.open=false;
  dialog.showModal=()=>{dialog.open=true;};
  // User close is delivered explicitly; cleanup need not synthesize another
  // event to reproduce an obsolete file-read continuation.
  dialog.close=()=>{dialog.open=false;};
  return {getElementById:id=>nodes.get(id)};
}

for(const outcome of ['resolve','reject']){
  test(`a file read from a closed package prompt cannot change its replacement (${outcome})`,async t=>{
    const original=globalThis.document;globalThis.document=fakeDocument();
    const controller=new AbortController(),nextController=new AbortController();
    t.after(()=>{
      controller.abort();nextController.abort();
      if(original===undefined)delete globalThis.document;else globalThis.document=original;
    });
    const get=id=>document.getElementById(id);let finishRead,failRead;
    const read=new Promise((resolve,reject)=>{finishRead=resolve;failRead=reject;});
    const old=settled(packageDialog.open({url:'https://p.invalid/old.tar.zst',signal:controller.signal}));
    get('package-file').files=[{size:1,arrayBuffer:()=>read}];
    get('package-file').dispatchEvent(new Event('change'));
    assert.equal(get('package-status').textContent,'Reading bundle…');
    get('package-dialog').close();get('package-dialog').dispatchEvent(new Event('close'));
    assert.equal((await old).error.name,'AbortError');
    const next=settled(packageDialog.open({url:'https://p.invalid/new.tar.zst',signal:nextController.signal}));
    const expectedStatus=get('package-status').textContent,expectedDisabled=get('package-load').disabled;
    if(outcome==='resolve')finishRead(new Uint8Array([1]).buffer);else failRead(new Error('old file read failed'));
    await flush();
    assert.equal(get('package-dialog').open,true);
    assert.equal(get('package-status').textContent,expectedStatus);
    assert.equal(get('package-load').disabled,expectedDisabled);
    nextController.abort();assert.equal((await next).error.name,'AbortError');
  });
}
