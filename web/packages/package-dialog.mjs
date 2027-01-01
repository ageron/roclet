import {session} from '../ports/roc.mjs';

const ask = 21, leave = 22, acceptRead = 23, fitsBundle = 24;
const cancelled=()=>new DOMException('Package loading cancelled','AbortError');
// Browser permission to read a user-selected file is independent of host CORS.
// The page has one package dialog; PackagePrompts decides what it shows.
function openDialog({url,error,retry,requesters=[],signal}) {
  return new Promise((resolve,reject)=>{
    const $=id=>document.getElementById(id),dialog=$('package-dialog'),input=$('package-file');
    const address=new URL(url);
    if(!['https:','http:'].includes(address.protocol)) {reject(new Error('Unsupported package download URL'));return;}
    if(signal.aborted) {reject(cancelled());return;}
    let finished=false;
    const current=()=>session(acceptRead,finished,signal.aborted,dialog.open);
    const cleanup=()=>{
      finished=true;
      input.removeEventListener('change',selected);dialog.removeEventListener('close',closed);signal.removeEventListener('abort',aborted);
      $('package-load').onclick=null;input.value='';dialog.close();
    };
    const closed=()=>{if(!dialog.open){cleanup();reject(cancelled());}};
    const aborted=()=>{cleanup();reject(cancelled());};
    const selected=async()=>{
      const file=input.files[0];input.value='';if(!file)return;
      if(!session(fitsBundle,Math.min(file.size,0xffffffff))) {$('package-status').textContent='Choose a bundle no larger than 32 MiB.';return;}
      $('package-load').disabled=true;$('package-status').textContent='Reading bundle…';
      try {
        const bytes=new Uint8Array(await file.arrayBuffer());
        if(!current())return;
        cleanup();resolve(bytes);
      } catch(error) {
        if(current()) {$('package-status').textContent=error.message;$('package-load').disabled=false;}
      }
    };
    $('package-download').href=address.href;$('package-url').textContent=address.href;showRequesters(requesters);
    $('package-error').textContent=error;$('package-status').textContent=retry?error:'';
    $('package-load').disabled=false;$('package-load').onclick=()=>input.click();
    input.addEventListener('change',selected);dialog.addEventListener('close',closed);signal.addEventListener('abort',aborted,{once:true});
    dialog.showModal();
  });
}
function showRequesters(requesters) {
  const node=document.getElementById('package-needed');
  node.textContent=requesters.length?`Needed by: ${requesters.join(', ')}`:'';node.hidden=!requesters.length;
}
export const packageDialog={open:openDialog,update:showRequesters};

// One page-level coordinator for package prompts from every notebook worker.
// Requests for the same URL join the open (or queued) prompt and one file
// selection serves them all, each with its own copy because the bytes are
// transferred to that worker. Different URLs wait their turn. A requester whose
// signal aborts leaves; the prompt closes when nobody is left. Cancel in the
// dialog is one decision and rejects every requester. A retry after rejected
// bytes is a new prompt for that requester only.
export class PackagePrompts {
  constructor(driver=packageDialog) {
    this.driver=driver;
    this.queue=new Set();
    this.shared=new Map();
    this.current=null;
  }
  request({url,error,retry=false,signal,requester=''}) {
    return new Promise((resolve,reject)=>{
      const action=['cancel','private','create','join'][session(ask,signal?.aborted,retry,this.shared.has(url))];
      if(action==='cancel') {reject(cancelled());return;}
      let group=this.shared.get(url);
      if(action!=='join') {
        group={url,error,retry,joiners:new Set(),controller:new AbortController()};
        if(action==='create') this.shared.set(url,group);
        this.queue.add(group);
      }
      const joiner={resolve,reject,signal,requester};
      joiner.abort=()=>this.leave(group,joiner);
      signal?.addEventListener('abort',joiner.abort,{once:true});
      group.joiners.add(joiner);
      if(group===this.current) this.driver.update?.(this.requesters(group));
      this.next();
    });
  }
  requesters(group) {return [...group.joiners].map(joiner=>joiner.requester).filter(Boolean);}
  forget(group) {
    // Another request for the same URL may arrive before the cancelled
    // dialog's rejection reaches settle. Keep its new mapping intact.
    if(this.shared.get(group.url)===group) this.shared.delete(group.url);
  }
  leave(group,joiner) {
    const member=group.joiners.delete(joiner);
    if(member) joiner.reject(cancelled());
    switch(session(leave,member,group.joiners.size,group===this.current)) {
      case 1: this.driver.update?.(this.requesters(group)); break;
      case 2: this.forget(group);group.controller.abort();break;
      case 3: this.forget(group);this.queue.delete(group);break;
    }
  }
  settle(group,outcome) {
    this.forget(group);
    for(const joiner of group.joiners) {joiner.signal?.removeEventListener('abort',joiner.abort);outcome(joiner);}
    group.joiners.clear();
    if(this.current===group) this.current=null;
    this.next();
  }
  next() {
    if(this.current || !this.queue.size) return;
    const group=this.current=this.queue.values().next().value;
    this.queue.delete(group);
    Promise.resolve().then(()=>this.driver.open({url:group.url,error:group.error,retry:group.retry,requesters:this.requesters(group),signal:group.controller.signal}))
      .then(bytes=>this.settle(group,joiner=>joiner.resolve(bytes.slice())),failure=>this.settle(group,joiner=>joiner.reject(failure)));
  }
}
