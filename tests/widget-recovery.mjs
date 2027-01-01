import {assert} from './harness.mjs';
import {renderDisplay} from '../web/rendering/display-view.mjs';

export async function widgetRecovery(report) {
  const config={key:'width',label:'Width',default:5,min:1,max:20,value:5,
    html:`<script>
      roclet.onValue(value=>roclet.setValue(value+1));
      addEventListener('message',event=>{
        if(event.data!=='burst') return;
        for(let i=0;i<500;i++) roclet.setValue(i%20+1);
      });
    </script>`};
  const make=async()=>{
    const changes=[];
    let valid=true,port;
    const root=renderDisplay({version:1,kind:'input',content:JSON.stringify(config),text:'Width'},'Width',{
      isCurrent:()=>valid,onInput:(key,value)=>changes.push([key,value]),
    });
    const frame=root.querySelector('iframe'),connect=frame.onload;
    // Keep a callback as if a delivery was already queued at revocation.
    frame.onload=()=>{
      const NativeChannel=window.MessageChannel;
      window.MessageChannel=class extends NativeChannel {constructor(){super();port=this.port1;}};
      try {connect();} finally {window.MessageChannel=NativeChannel;}
    };
    document.body.prepend(root);
    await root.rendered;
    const receive=port.onmessage;
    return {root,frame,changes,revoke:()=>{valid=false;},
      deliver:(value,key='width')=>receive({target:port,data:{type:'value',key,value}})};
  };
  const first=await make();
  try {
    for(const value of [0,21,'9',NaN,Infinity,5]) first.deliver(value);
    first.deliver(8,'height');
    first.frame.contentWindow.postMessage('burst','*');
    for(let i=0;!first.changes.length && i<100;i++) await new Promise(resolve=>setTimeout(resolve,20));
    assert.deepEqual(first.changes,[['width',20]]);
    first.revoke();first.deliver(9);
    assert(!first.frame.isConnected);
    assert.deepEqual(first.changes,[['width',20]]);
  } finally {first.root.dispose();first.root.remove();}
  const second=await make();
  try {
    second.frame.srcdoc='<p>Different document</p>';
    second.deliver(9);
    assert.deepEqual(second.changes,[]);
    assert(!second.frame.isConnected);
  } finally {second.root.dispose();second.root.remove();}
  const third=await make();
  try {
    for(let i=0;i<100 && third.frame.isConnected;i++) third.deliver(i%2+1);
    assert(third.changes.length<100);
    assert(!third.frame.isConnected);
    const before=third.changes.length;
    third.deliver(9);
    assert.equal(third.changes.length,before);
  } finally {third.root.dispose();third.root.remove();}
  report('input ports coalesce bursts, suppress echoes, reject invalid keys and values, bound direct floods and revoke replaced sources and generations');
}
