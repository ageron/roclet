import {categories,dependencies,snippets,matchingSnippets,snippetPosition,prepareSnippet} from './snippets.mjs';
import {renderDisplay} from './display-view.mjs';
import {closeMenus} from './notebook-panel.mjs';
const byId = new Map(snippets.map(snippet => [snippet.id, snippet]));

export class SnippetDialog {
  constructor() {
    this.dialog=document.getElementById('snippet-dialog');
    this.epoch=0;
    this.$=id=>this.dialog.querySelector(`[data-snippet="${id}"]`);
    this.$('search').oninput=()=>this.renderList();
    this.$('category').onchange=()=>this.renderList();
    this.dialog.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();this.dialog.close();}
    });
    for(const [id,label] of Object.entries(categories)) {
      const option=document.createElement('option');option.value=id;option.textContent=label;this.$('category').append(option);
    }
    this.$('list').onkeydown=event=>{
      const buttons=[...this.$('list').querySelectorAll('button')],index=buttons.indexOf(document.activeElement);
      const next=snippetPosition(event.key,index,buttons.length);
      if(buttons[next]){event.preventDefault();buttons[next].focus();this.select(buttons[next].dataset.id);}
    };
    this.$('search').onkeydown=event=>{
      if(event.key!=='ArrowDown')return;
      event.preventDefault();
      const first=this.$('list').querySelector('button');
      if(first){first.focus();this.select(first.dataset.id);}
    };
    this.$('insert').onclick=()=>{
      try {
        if(!this.target.notebook.isRevision(this.stamp))throw Error('The notebook changed. Close and reopen Insert.');
        this.target.insertSnippet(this.selected,this.urls,this.position);
        this.inserted=true;this.dialog.close();this.target.editSelection();
      } catch(error){this.$('status').textContent=error.message;}
    };
    this.dialog.addEventListener('close',()=>{
      if(this.dialog.open)return; // Ignore a queued close event after reopening.
      this.disposePreview();
      if(!this.inserted && this.target?.notebook.isRevision(this.stamp))this.target.focusSelection();
    });
  }
  async open(target,category='all',position) {
    closeMenus();
    const epoch=++this.epoch;
    await target.prepareInsertion();
    if (epoch!==this.epoch) return;
    this.target=target;this.stamp=target.notebook.captureGuard();this.position=position??target.insertionPosition();this.inserted=false;
    this.$('target').textContent=`Insert into ${target.title} · ${this.position ? `after cell ${this.position}`:'at start'}`;
    this.$('category').value=category;this.$('search').value='';this.$('status').textContent='';
    // Resolve the curated pins from assets that are also included offline.
    try {
      this.urls??=await (async()=>{
        const response=await fetch('./vendor/roc-packages/manifest.json');
        if(!response.ok)throw Error('Snippet packages are unavailable. Reload or rebuild this distribution.');
        const manifest=await response.json(),urls={};
        for(const [id,dep] of Object.entries(dependencies)) {
          if(dep.pin) {
            const pin=await fetch(dep.pin);
            if(!pin.ok)throw Error(`${dep.label} is unavailable in this distribution.`);
            urls[id]=(await pin.text()).trim();
          } else urls[id]=manifest.packages.find(p=>p.package===dep.repository && p.version===dep.version)?.url;
        }
        return urls;
      })();
    } catch(error){target.notice(error.message);return;}
    if (epoch!==this.epoch || !target.notebook.isRevision(this.stamp)) return;
    this.selected=null;this.renderList();this.dialog.showModal();this.$('search').focus();
  }
  renderList() {
    const {ids,selected}=matchingSnippets(this.$('category').value,this.$('search').value,this.selected?.id);
    this.$('list').replaceChildren();
    for(const id of ids) {
      const snippet=byId.get(id);
      const button=document.createElement('button');button.type='button';button.dataset.id=snippet.id;
      const title=document.createElement('strong'),detail=document.createElement('small');title.textContent=snippet.title;detail.textContent=categories[snippet.category];button.append(title,detail);
      button.onclick=()=>this.select(snippet.id);this.$('list').append(button);
    }
    this.$('empty').hidden=ids.length>0;
    this.select(selected);
  }
  disposePreview(){for(const node of this.$('preview').children)node.dispose?.();this.$('preview').replaceChildren();}
  select(id) {
    for(const button of this.$('list').children)button.setAttribute('aria-pressed',String(button.dataset.id===id));
    // A narrower search can leave the same item selected. Keep its preview
    // and avoid resending the notebook when neither input has changed.
    const state=this.target.notebook.state;
    if(id && this.selected?.id===id && this.documentId===state.id && this.previewRevision===state.revision)return;
    this.previewRevision=state.revision;
    this.selected=byId.get(id);this.disposePreview();
    this.$('detail').hidden=!this.selected;this.$('insert').disabled=!this.selected;this.$('status').textContent='';
    if(!this.selected)return;
    const snippet=this.selected;
    this.$('title').textContent=snippet.title;this.$('description').textContent=snippet.description;
    if(typeof snippet.preview==='string'){const pre=document.createElement('pre');pre.textContent=snippet.preview;this.$('preview').append(pre);}
    else {const view=renderDisplay(snippet.preview,snippet.preview.text,{onInput:()=>{}});if(view)this.$('preview').append(view);}
    try {
      const recipe=prepareSnippet(state,snippet,this.urls);
      this.$('code').textContent=recipe.source;
      const uses=Object.keys(snippet.modules).map(id=>dependencies[id].label);
      this.$('dependencies').textContent=recipe.added.length?`Adds ${recipe.added.join(' and ')}. Packages and imports are included automatically.`:uses.length?`Uses ${uses.join(' and ')}. Imports are included automatically.`:'No packages needed.';
    } catch(error){this.$('code').textContent=snippet.source;this.$('dependencies').textContent='';this.$('status').textContent=error.message;this.$('insert').disabled=true;}
  }
}
