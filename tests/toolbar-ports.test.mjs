import {test} from 'node:test';
import assert from 'node:assert/strict';
import ports, {publishToolbar, toolbarActions} from '../web/ports/toolbar-ports.mjs';

test('a workspace observation is passive and commands cannot cross a changed panel binding', t => {
  globalThis.window = new EventTarget();
  globalThis.document = {documentElement:{dataset:{}}};
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const panel = id => ({
    title:id, notebook:{state:{id, source:'private'}, generation:1, captureGuard(){return {generation:this.generation};}},
  });
  const left=panel('a'), right=panel('b');
  const bench={left,right,panels:[left,right],active:left,slotOf:p=>p===left?'left':'right'};
  const observations=[], commands=[];
  const stop=ports['roclet/studio/workspace'].subscribe({}, {emit:state=>observations.push(state)});
  const {command}=ports['roclet/studio/command'];
  for (const id of ['open-local','save','new','undo','activate']) toolbarActions[id]=()=>commands.push(id);
  const publish=()=>{
    publishToolbar(bench,{});
    const {active:slot, binding}=observations.at(-1);
    return {binding,slot,notebook:observations.at(-1)[slot].notebook};
  };
  const before=publish();
  publish();
  assert.equal(observations.length,1);
  assert(!JSON.stringify(observations).includes('private'));
  bench.narrow={matches:true};
  command({...before,id:'activate',value:'right'});
  bench.narrow.matches=false;
  bench.holdScheduling=true;
  command({...before,id:'open-local'});
  bench.holdScheduling=false;
  left.notebook.pendingInput=true;
  command({...before,id:'save'});
  left.notebook.pendingInput=false;
  bench.active=right;
  command({...before,id:'new'});
  publish();
  command({...before,id:'open-local'});
  bench.active=left;
  const returned=publish();
  command({...before,id:'save'});
  right.notebook.generation++;
  command({...returned,id:'activate',value:'right'});
  const otherReopened=publish();
  left.notebook.generation++;
  command({...otherReopened,id:'new'});
  const reopened=publish();
  command({...otherReopened,id:'save'});
  assert.deepEqual(commands,[]);
  command({...reopened,id:'undo'});
  assert.deepEqual(commands,['undo']);
  bench.disposed=true;
  command({...reopened,id:'open-local'});
  bench.disposed=false;
  stop();
  command({...reopened,id:'open-local'});
  assert.deepEqual(commands,['undo']);
});
