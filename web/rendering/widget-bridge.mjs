import {acceptsValue} from '../ports/roc.mjs';

// Inserted before user HTML. A navigation must not inherit the connection
// intended for the original opaque-origin srcdoc.
export const widgetBootstrap = nonce => `<script>
(() => {
  let port, value, notifying=false, scheduled=false, pending;
  const callbacks=new Set();
  const notify=callback=>{notifying=true;try{callback(value);}finally{notifying=false;}};
  window.roclet=Object.freeze({
    setValue(next) {
      if(!port || notifying || !Number.isFinite(next)) return;
      pending=next;
      if(scheduled) return;
      scheduled=true;
      requestAnimationFrame(()=>{
        scheduled=false;
        port.postMessage({type:'value',value:pending});
      });
    },
    onValue(callback) { if(typeof callback!=='function') throw new TypeError('Expected a function'); callbacks.add(callback); if(value!==undefined) notify(callback); return ()=>callbacks.delete(callback); }
  });
  window.addEventListener('message',event=>{
    if(event.source!==parent || event.data?.type!=='roclet-connect' || !event.ports[0] || port) return;
    port=event.ports[0];
    event.stopImmediatePropagation();
    port.onmessage=event=>{
      if(event.data?.type!=='value' || !Number.isFinite(event.data.value)) return;
      value=event.data.value;
      for(const callback of callbacks) {try{notify(callback);}catch(error){console.error(error);}}
    };
    port.start();port.postMessage({type:'ready',nonce:${JSON.stringify(nonce)}});
  });
})();
</script>`;

export function connectWidget(root,frame,config,{nonce,onInput,isCurrent}) {
  const source=frame.srcdoc;
  let port, disposed=false, ready=false, current=config.value, sent;
  let rendered;root.rendered=new Promise(resolve=>{rendered=resolve;});
  const active=()=>!disposed && root.isConnected && frame.parentNode===root &&
    frame.srcdoc===source && isCurrent();
  const fail=()=>{
    root.dispose();
    root.querySelector('details')?.setAttribute('open','');
  };
  const timer=setTimeout(fail,20000);
  const send=()=>{
    if(!ready || sent===current || !active()) return;
    sent=current;
    port.postMessage({type:'value',value:current});
  };
  frame.onload=()=>{
    if(!active() || port) {fail();return;}
    const channel=new MessageChannel();port=channel.port1;
    // Limit work even if authored code bypasses the API or posts directly.
    // Allow brief bursts and up to 120 proposals/second for smooth dragging.
    let budget=32,last=performance.now();
    port.onmessage=event=>{
      if(event.target!==port || !active()) {fail();return;}
      const now=performance.now();
      budget=Math.min(32,budget+(now-last)*0.12)-1;
      last=now;
      if(budget<0) {fail();return;}
      const message=event.data;
      if(!ready) {
        if(message?.type!=='ready' || message.nonce!==nonce) {fail();return;}
        ready=true;clearTimeout(timer);send();rendered();return;
      }
      if(message?.type!=='value' || ('key' in message && message.key!==config.key) ||
         message.value===current || !acceptsValue(config,message.value)) return;
      onInput(config.key,message.value);
      current=message.value;
    };
    port.start();
    // Opaque sandbox origins require '*'. The private port accepts values
    // only after the original document has returned its challenge.
    frame.contentWindow.postMessage({type:'roclet-connect'},'*',[channel.port2]);
  };
  root.setWidgetValue=value=>{
    if(!active()) return false;
    current=value;send();return true;
  };
  root.dispose=()=>{
    clearTimeout(timer);rendered();disposed=true;frame.onload=null;
    if(port) {port.onmessage=null;port.close();}
    frame.remove();
  };
}
