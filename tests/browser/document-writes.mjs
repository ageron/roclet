import {ChangeSet,EditorSelection,Text} from '@codemirror/state';
import {admissible,ranges} from '../../web/ports/document-port.mjs';
import {CellEditor} from '../../web/editor/cell-editor.mjs';
import {Notebook,newDraft,makeCell} from '../../web/notebook/edit-model.mjs';
import {DraftStore} from '../../web/storage/edit-store.mjs';
import {assert} from '../harness.mjs';

const log = document.querySelector('#log'), status = document.querySelector('#status');
const report = text => { log.textContent += 'PASS ' + text + '\n'; };
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function until(test) {
  for(let i=0;i<500;i++) { if(test()) return; await wait(5); }
  throw Error('Expected effect did not arrive');
}
const answer = value => ({status:'ok', evaluation:{values:[{root:'out_width',text:String(value)}]}});
const store = new DraftStore('document-writes-'+crypto.randomUUID());
const writes=[], runs=[];
let gate;
const commit = store.commitSave.bind(store);
store.commitSave = async ticket => {
  writes.push(ticket);
  const waitForReceipt = gate;
  const receipt = await commit(ticket);
  await waitForReceipt?.promise;
  return receipt;
};
const notebook = new Notebook(null,store,{
  deferScheduling:true,
  session:{
    invalidate(){}, stop(){},
    request(request,options) {
      const pending = Promise.withResolvers();
      runs.push({...pending,request,options});
      return pending.promise;
    },
  },
});
async function load(source='out_width = 5') {
  const record=newDraft();
  record.cells[0].source=source;
  record.inputValues.width=5;
  await notebook.initialize({record});
  writes.length=0;
  runs.length=0;
}
async function replay(newerFirst) {
  await load();
  const ticket = notebook.delivery();
  const first = notebook.setInputValue('width',6,ticket);
  assert(notebook.setInputValue('width',6,ticket).duplicate);
  assert.throws(()=>notebook.setInputValue('width',9,ticket));
  assert.equal(notebook.state.revision,first.revision);
  const six=notebook.run(undefined,{automatic:true});
  await until(()=>runs.length===1);
  notebook.setInputValue('width',7);
  const seven=notebook.run(undefined,{automatic:true});
  await until(()=>runs.length===2);
  for(const i of newerFirst?[1,0]:[0,1]) {
    runs[i].resolve(answer(i+6));
    await [six,seven][i];
    if(notebook.result) assert.equal(notebook.result.evaluation.values[0].text,'7');
  }
  assert.equal(notebook.result.evaluation.values[0].text,'7');
  assert.equal(writes.length,2);
  assert.equal(runs.length,2);
  assert.equal(writes[1].expected,writes[0].next);
  notebook.undo();
  assert.equal(notebook.state.inputValues.width,5);
  notebook.undo(true);
  assert.equal(notebook.state.inputValues.width,7);
  await notebook.saveChain;
}
async function lateSave() {
  await load();
  gate=Promise.withResolvers();
  notebook.setInputValue('width',6);
  await until(()=>writes.length===1);
  notebook.setInputValue('width',7);
  const first=gate;
  gate=Promise.withResolvers();
  first.resolve();
  // The first transaction has to finish and consume its own gate first.
  await until(()=>writes.length===2);
  assert.equal(writes[1].expected,writes[0].next);
  assert(!notebook.savedCurrent);
  gate.resolve();
  await notebook.saveChain;
  assert(notebook.savedCurrent);
  gate=null;
  assert.equal((await store.get(notebook.state.id)).inputValues.width,7);
  assert.equal(runs.length,0);
}
async function imported() {
  await load('import Geometry\nout_width = Geometry.width');
  notebook.setProjectFile('Geometry.roc','width = 6');
  const before=notebook.run();
  await until(()=>runs.length===1);
  notebook.setProjectFile('Geometry.roc','width = 7');
  const current=notebook.run();
  await until(()=>runs.length===2);
  assert.deepEqual(runs[0].request.draft,runs[1].request.draft);
  assert.notEqual(runs[0].request.files[0].source,runs[1].request.files[0].source);
  runs[1].resolve(answer(7)); await current;
  runs[0].resolve(answer(6)); await before;
  assert.equal(notebook.result.evaluation.values[0].text,'7');
  assert.equal(writes.length,2);
  assert.equal(runs.length,2);
}
async function editing() {
  const raw = 'A\r\n🙂B\rC\nD';
  await load(raw);
  const rejected=[], conflicts=[];
  const editor=new CellEditor(document.body,{
    source:raw,onRejected:error=>rejected.push(error),
    onConflict:(error,read)=>conflicts.push(read()),
    onComposition:value=>notebook.composition(value),
    onSelection:value=>notebook.selectCell(0,value),
    delivery:()=>notebook.delivery(),
    onChange:(snapshot,phase,selection,receipt)=>notebook.editCell(0,snapshot,phase,selection,receipt),
  });
  const {view}=editor;
  const text=()=>notebook.state.cells[0].source;
  const sync=()=>editor.sync(text(),'code',notebook.state.cells[0].editorSelection);
  const selection=EditorSelection.create([EditorSelection.range(1,0),EditorSelection.range(5,4)],1);
  try {
    view.dispatch({selection});
    view.dispatch({changes:[{from:1,insert:'x\n'},{from:4,insert:'y'}]});
    assert.equal(text(),'Ax\r\n\r\n🙂yB\rC\nD');
    const run=notebook.run();
    await until(()=>runs.length===1);
    assert.equal(runs[0].request.draft.cells[0].source,text());
    assert.equal(writes.length,1);
    runs[0].resolve(answer(5)); await run;
    notebook.undo();sync();
    assert.equal(text(),raw);
    assert.deepEqual(view.state.selection.toJSON(),selection.toJSON());
    const revision=notebook.state.revision;
    view.dispatch({changes:{from:3,insert:'x'}});
    view.dispatch({changes:{from:0,insert:'a'.repeat(4194305)}});
    await wait(0);
    assert.equal(rejected.length,2);
    assert.equal(notebook.state.revision,revision);
    const ime = type => view.contentDOM.dispatchEvent(new CompositionEvent(type,{bubbles:true}));
    ime('compositionstart');
    view.dispatch({changes:{from:0,insert:'あ'}});
    assert.equal(text(),raw);
    assert(!notebook.savedCurrent);
    assert.equal(await notebook.run(),null);
    view.dispatch({changes:{from:0,to:1,insert:''}});
    ime('compositionend'); await wait(10);
    assert.equal(notebook.state.revision,revision);
    ime('compositionstart');
    view.dispatch({changes:{from:0,insert:'あ'}});
    ime('compositionend');
    view.dispatch({changes:{from:0,to:1,insert:'愛'}});
    await wait(10);
    assert.equal(text(),'愛'+raw);
    assert.equal(notebook.state.revision,revision+1);
    notebook.undo();sync();
    assert.equal(text(),raw);
    const delivery=notebook.delivery();
    notebook.editCell(0,'one',false,null,delivery);
    assert(notebook.editCell(0,'one',false,null,delivery).duplicate);
    assert.throws(()=>notebook.editCell(0,'two',false,null,delivery));
    notebook.replaceCells([makeCell('code','two')]);
    assert.throws(()=>notebook.editCell(0,'one',false,null,delivery));
    view.dispatch({changes:{from:0,insert:'late'}});
    assert.deepEqual(conflicts,['late'+raw]);
    assert.equal(text(),'two');
    assert(view.state.doc.toString().startsWith('late'));
  } finally {editor.destroy();}
}
async function orderedChanges() {
  await load('ab');
  let last;
  const editor=new CellEditor(document.body,{
    source:'ab',delivery:()=>notebook.delivery(),
    onChange:(snapshot,phase,selection,receipt)=>{
      last=()=>notebook.editCell(0,snapshot,phase,selection,receipt);
      last(); // Drop the host's acknowledgement and continue editing.
    },
  });
  try {
    editor.view.dispatch({changes:{from:1,insert:'X'}});
    const replayFirst=last;
    editor.view.dispatch({changes:{from:1,to:2,insert:'Y'}});
    assert(last().duplicate);
    assert.throws(replayFirst);
    await notebook.flushEdits();
    assert.equal(writes.length,1);
    assert.equal(writes[0].record.cells[0].source,'aYb');
    assert.equal(notebook.state.revision,3);
    notebook.undo();
    assert.equal(notebook.state.cells[0].source,'ab');
    await notebook.saveChain;
  } finally {editor.destroy();}
}
async function crossSession() {
  await load('same');
  const conflicts=[];
  const editor=new CellEditor(document.body,{
    source:'same',delivery:()=>notebook.delivery(),
    onChange:(snapshot,phase,selection,receipt)=>notebook.editCell(0,snapshot,phase,selection,receipt),
    onConflict:(_,read)=>conflicts.push(read()),
  });
  try {
    const pending=editor.view.state.update({changes:{from:0,insert:'late '}});
    // Reopening the same document can match the base, key and revision.
    await notebook.replace(structuredClone(notebook.state));
    editor.view.dispatch(pending);
    assert.deepEqual(conflicts,['late same']);
    assert.equal(notebook.state.cells[0].source,'same');
    assert(!notebook.canUndo);
  } finally {editor.destroy();}
}
function rangeGrowth() {
  // Count the actual CM -> Roc data, with setup and CM's own selection
  // normalization separate from the reads performed by the range adapter.
  for (const size of [64,128,256,512,1024]) {
    const before=Text.of(['x'.repeat(size*2)]);
    const cursor=i=>EditorSelection.cursor(2*i);
    const coincident=EditorSelection.create(Array.from({length:size},()=>cursor(0)));
    assert.equal(coincident.ranges.length,1);
    const total={};
    for(const [name,changes,selection] of [
      ['carets',Array.from({length:size},(_,i)=>({from:i*2,to:i*2+1,insert:'y'})),
        EditorSelection.create(Array.from({length:size},(_,i)=>cursor(i)),size>>1)],
      ['coincident',{from:0,insert:'x'},coincident],
      ['combining',{from:0,insert:'a'+'\u0301'.repeat(size)},EditorSelection.single(size+1)],
      ['paste',{from:0,insert:'🙂'.repeat(size*128)},EditorSelection.single(size*256)],
    ]) {
      const patch=ChangeSet.of(changes,before.length), after=patch.apply(before);
      // Both TextNode.sliceString and Text.toString read leaf slices.
      // Count each materialized unit once at that boundary.
      const leaf=Object.getPrototypeOf(before), slice=leaf.sliceString;
      let copied=0;
      leaf.sliceString=function(...args){const s=slice.apply(this,args);copied+=s.length;return s;};
      try {
        const words=ranges(before,after,patch,selection.toJSON());
        assert(admissible(words));
        assert.equal(words[3],selection.mainIndex);
        const inserted=name==='paste'?size*256:name==='combining'?size+1:name==='carets'?size:1;
        assert(copied<=inserted+8*selection.ranges.length);
        assert.equal(words.length,4+6*selection.ranges.length);
        total[name]={copied,portBytes:words.length*4};
      } finally {leaf.sliceString=slice;}
    }
    report(JSON.stringify({size,...total}));
  }
}
async function historyCost() {
  await load('');
  const editor=new CellEditor(document.body,{
    onChange:(snapshot,phase,selection)=>notebook.editCell(0,snapshot,phase,selection),
  });
  const original=Text.prototype.toString;
  let exposed=0;
  Text.prototype.toString=function(){exposed+=this.length;return original.call(this);};
  try {
    for(let size=1;size<=128;size++) {
      notebook.endGroup();
      editor.view.dispatch({changes:{from:size-1,insert:'x'}});
      assert.equal(notebook.history.length,Math.min(size,100));
      if([8,16,32,64,128].includes(size)) report(JSON.stringify({groups:size,history:notebook.history.length,exposed}));
    }
    assert(exposed<=128*3,'Checkpointing flattened old versions');
    await notebook.flushEdits();
    assert.equal(writes.length,1);
    assert.equal(notebook.history[0].cells[0].source.length,28);
  } finally {Text.prototype.toString=original;editor.destroy();}
}
async function cumulative() {
  for (const size of [256,512,1024,2048,4096]) {
    await load('');
    const editor=new CellEditor(document.body,{
      onChange:(snapshot,phase,selection)=>notebook.editCell(0,snapshot,phase,selection),
    });
    const original=Text.prototype.toString;
    let exposed=0;
    Text.prototype.toString=function(){exposed+=this.length;return original.call(this);};
    try {
      for(let i=0;i<size;i++) editor.view.dispatch({changes:{from:i,insert:'a'}});
      assert.equal(notebook.state.revision,size+1);
      assert(exposed<=size*3,'Repeated text extraction: '+exposed);
      await notebook.flushEdits();
      assert.equal(writes.length,1);
      assert.equal(writes[0].record.cells[0].source,'a'.repeat(size));
      assert(exposed<=size*4);
      report(JSON.stringify({size,exposed,writes:writes.length,history:notebook.history.length}));
    } finally {Text.prototype.toString=original;editor.destroy();}
  }
}
try {
  await replay(false); await replay(true);
  report('Both completion orders, duplicate and lost edit receipts, grouped input undo/redo');
  await lateSave();
  report('A superseded receipt advances the CAS token without marking the next edit saved');
  await imported();
  report('A module-only edit invalidates an in-flight full result');
  await editing();
  report('CodeMirror, selection, CRLF, emoji, rejected batches, composition and stale bases');
  await orderedChanges();
  report('Back-to-back replacement keeps its actual base after a lost edit receipt');
  await crossSession();
  report('An edit prepared before reopen cannot write through an identical cell and revision');
  rangeGrowth();
  await historyCost();
  await cumulative();
  status.textContent='PASS';
  document.documentElement.dataset.result='pass';
} catch(error) {
  status.textContent='FAIL';
  log.textContent+=error.stack;
  document.documentElement.dataset.result='fail';
} finally {
  gate?.resolve();
  notebook.dispose();
  await notebook.saveChain;
  store.close(); indexedDB.deleteDatabase(store.name);
}
