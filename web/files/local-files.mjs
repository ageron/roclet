import {canExport, extensionFor, reuseFile} from '../ports/roc.mjs';
import {serverProject} from './server-project.mjs';
// Browser file handles last for this page; server-backed paths survive in recovery drafts.
export class LocalFiles {
  bindings = new Map();
  saving = false;
  get(state) {
    if(serverProject && state.serverFile && !this.bindings.has(state.id) && state.serverFile.project===serverProject.config.root) {
      const file=state.serverFile;
      this.bindings.set(state.id,{handle:serverProject.handle(file.path),source:file.source,revision:file.revision,format:file.format});
    }
    return this.bindings.get(state.id);
  }
  async bind(notebook,handle,source,revision,format) {
    this.bindings.set(notebook.state.id,{handle,source,revision,format});
    if(handle.serverPath) {
      notebook.bindServer({project:handle.projectRoot,path:handle.serverPath,source,revision,format});
      await notebook.persist();
    } else if (notebook.state.serverFile) notebook.bindServer(undefined);
  }
  status(state) {
    const file=this.get(state);
    if (!file) return '';
    return `${file.revision===state.revision ? 'Saved to' : 'Unsaved changes to'} ${file.handle.name}`;
  }
  async open(notebook,handle) {
    const stamp=notebook.captureGuard?.();
    const file=await handle.getFile();
    if(file.exists===false)throw new Error('This file no longer exists on disk. Use Save as to keep your recovered edits.');
    if(file.size>256*1024)throw new Error('Roclet notebooks are limited to 256 KiB.');
    const source=await file.text();
    if (stamp && !notebook.isRevision(stamp)) throw new DOMException('The notebook changed while opening the file.', 'AbortError');
    await notebook.open(source,file.name);
    await this.bind(notebook,handle,source,notebook.state.revision,notebook.state.format);
  }
  async save(notebook,pick,{as=false}={}) {
    if(this.saving)throw new Error('A file save is already in progress.');
    this.saving=true;
    const {id,revision,format}=notebook.state, generation=notebook.captureGuard?.()?.generation;
    const sameSession=()=>notebook.state.id===id && notebook.captureGuard?.()?.generation===generation;
    const current=this.get(notebook.state);
    const unchanged=()=>{if(notebook.pendingInput || !sameSession() || notebook.state.revision!==revision)throw new Error('The notebook changed during saving. Save again to write the latest version.');};
    let writable;
    try {
      unchanged();
      // Invoke the picker before any asynchronous compilation loses user activation.
      const handle=reuseFile(as, current, format) ? current.handle : await pick();
      unchanged();
      const extension=extensionFor(format);
      if(!handle.name.toLowerCase().endsWith(extension))throw new Error(`Choose a ${extension} filename for this notebook format.`);
      const before=await handle.getFile(),disk=await before.text();
      const same=current && await handle.isSameEntry(current.handle);
      if(same && disk!==current.source)throw new Error('This file changed outside Roclet. Open it again to load those changes, or use Save as to keep your version in a different file.');
      if(handle.queryPermission && await handle.queryPermission({mode:'readwrite'})!=='granted') {
        unchanged();
        if(await handle.requestPermission({mode:'readwrite'})!=='granted')throw new Error('File write permission was not granted. Your browser draft is still available.');
      }
      unchanged();
      const result=await notebook.inspect('export',format,handle.serverPath ? {localFile:{project:handle.projectRoot,path:handle.serverPath}} : {});
      unchanged();
      if(!canExport(format, result.status))throw new Error('Fix the errors before saving runnable Roc, or switch to Markdown to save unfinished source.');
      if(await (await handle.getFile()).text()!==disk)throw new Error('The file changed while preparing the save. No changes were written; try Save as.');
      unchanged();
      writable=await handle.createWritable();
      unchanged();
      await writable.write(result.source);
      unchanged();
      await writable.close();writable=null;
      if(sameSession())await this.bind(notebook,handle,result.source,revision,format);
      else if(notebook.state.id!==id)this.bindings.set(id,{handle,source:result.source,revision,format});
      // A completed disk write is also a recovery copy if browser storage fails.
      if(!notebook.pendingInput && sameSession() && notebook.state.revision===revision)notebook.markDownloaded?.();
      return handle.name;
    } finally {
      if(writable)await writable.abort().catch(()=>{});
      this.saving=false;
    }
  }
}
export const localFiles=new LocalFiles();
