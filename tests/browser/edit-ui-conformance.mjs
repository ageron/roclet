import { activateHover, closeHoverTooltips } from '@codemirror/view';
import { EditorSelection, Text } from '@codemirror/state';
import { openSearchPanel } from '@codemirror/search';
import { editorFor } from '../../web/editor/cell-editor.mjs';
import { startNotebook } from '../../web/edit.mjs';
import { DraftStore } from '../../web/storage/edit-store.mjs';
import { makeCell } from '../../web/notebook/edit-model.mjs';
import { CellSelection, insertionIndex, encodeCells, decodeCells, cellMime } from '../../web/notebook/edit-cells.mjs';
import { assert } from '../harness.mjs';
const name = `roclet-ui-test-${crypto.randomUUID()}`, store = new DraftStore(name);
let bench, notebook, log = '', count = 0;
const report = text => { count++; log += `PASS ${text}\n`; parent.postMessage({rocletUiTest:true,status:`${count} checks passed…`,log},new URL(document.baseURI).origin); };
const until = async predicate => { for (let i=0;i<500;i++) { if (predicate()) return; await new Promise(resolve=>setTimeout(resolve,20)); } throw new Error('Timed out waiting for UI'); };
const $ = id => document.getElementById(id);
const cards = () => [...document.querySelectorAll('.cell')];
const inputs = () => cards().map(c=>c.querySelector('.cm-content'));
const selected = () => cards().flatMap((c,i)=>c.dataset.selected==='true'?[i]:[]);
const key = (value, extra={}) => {
  // Mod shortcuts use the editor's host-platform binding. Explicit Meta arrow
  // navigation is also supported on other platforms and is tested as written.
  if(extra.metaKey && !/Mac/.test(navigator.platform) && (!value.startsWith('Arrow') || extra.altKey)) extra={...extra,metaKey:false,ctrlKey:true};
  const event=new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true,...extra}); document.activeElement.dispatchEvent(event); return event;
};
const input = (node,value) => { const view=editorFor(node).view; view.dispatch({changes:{from:0,to:view.state.doc.length,insert:value},selection:{anchor:value.length},userEvent:'input'}); };
const isHidden = node => editorFor(node).dom.hidden;
const source = node => editorFor(node).source;
const assertCellNumbers = () => cards().forEach((card,index) => {
  assert.match(card.querySelector('.cell-label').textContent,new RegExp(`^Cell ${index+1}(?: · |$)`));
  assert.equal(Number(card.querySelector('.gutter').textContent),index+1);
});
const clipboard = (action,data=new DataTransfer()) => {
  const event=new ClipboardEvent(action,{bubbles:true,cancelable:true,clipboardData:data});
  // Firefox creates a new transfer for synthetic events, losing the paste fixture.
  if(event.clipboardData!==data) Object.defineProperty(event,'clipboardData',{value:data});
  document.activeElement.dispatchEvent(event);
  return {data,event};
};
try {
  const range=new CellSelection(); range.reconcile(['a','b','c']); range.select('b'); range.move(1,true); assert.deepEqual(range.selected,['b','c']); range.move(-1,true); assert.deepEqual(range.selected,['b']); range.move(-1,true); assert.deepEqual(range.selected,['a','b']); range.move(-1,true); assert.deepEqual(range.selected,['a','b']); range.reconcile(['c']); assert.deepEqual(range.selected,['c']); range.reconcile([]); assert.deepEqual(range.selected,[]);
  report('range selection extends, shrinks, reverses, clamps and reconciles removed cells');
  const hidden=makeCell('generated','main! = 1'), a=makeCell(), b=makeCell();
  assert.equal(insertionIndex([a,hidden,b],1),2); assert.equal(insertionIndex([a,b,hidden],2),2); assert.equal(insertionIndex([hidden],0),0);
  const original=makeCell('markdown','🙂\n# %%\n```roc\n1\n```'); original.attributes='id=notes'; original.outputs=[{source:'old'}];
  const encoded=encodeCells([original]), decoded=decodeCells(encoded);
  assert.equal(decoded[0].source,original.source); assert.equal(decoded[0].attributes,'id=notes'); assert.notEqual(decoded[0].key,original.key); assert.deepEqual(decoded[0].outputs,[]);
  assert.notEqual(decodeCells(encoded)[0].key,decoded[0].key); assert.equal(decodeCells('1 + 2')[0].source,'1 + 2');
  assert.throws(()=>decodeCells('Roclet cells v1\n['),/malformed/); assert.throws(()=>decodeCells('Roclet cells v1\n[{"kind":"generated","source":"","attributes":""}]'),/invalid/); assert.throws(()=>decodeCells('🙂'.repeat(70000)),/256 KiB/);
  report('clipboard preserves source and kinds with fresh keys; malformed, generated and oversized payloads are rejected');
  bench = await startNotebook(store); assert(bench);
  notebook = bench.left.notebook; await until(()=>notebook.result?.evaluation?.values?.length===2);
  $('auto').checked=false; $('auto').dispatchEvent(new Event('change'));
  assertCellNumbers(); assert.match(cards()[1].querySelector('.cell-label').textContent,/^Cell 2 · id=1$/);
  report('cell menus show visible one-based positions and label inferred output IDs separately');
  const ids=[...document.querySelectorAll('[id]')].map(node=>node.id);
  assert.equal(new Set(ids).size,ids.length,`Duplicated ids: ${ids.filter((id,i)=>ids.indexOf(id)!==i).join(', ')}`);
  for(const id of ['title','auto','run','stop','status','save-status','selection-status','notice','document-diagnostics','app-header','app-header-source','notebook','cells','source-pane','source']) assert($(id),`Missing legacy id ${id}`);
  assert(cards().every(card=>card.querySelector(`#result-${CSS.escape(card.dataset.key)}`)),'Result ids lost their cell keys');
  report('U3: no element id is duplicated and the primary panel keeps the legacy ids');
  const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  assert($('title').closest('.panel-title'),'The title is not in the panel title bar');
  assert(!document.querySelector('.document-bar input:not([type=file])'),'The page header still holds a title input');
  assert($('title').getBoundingClientRect().bottom<=cards()[0].getBoundingClientRect().top,'The title is not above the first cell');
  for(const id of ['auto','run','stop']) assert($(id).closest('.panel-title'),`${id} is not in the panel title bar`);
  report('U1: the title and run controls sit in the panel title bar above the first cell; the header has no title');
  const panelRoot=$('notebook').closest('.notebook-panel'),statusBar=panelRoot.querySelector('.status-bar'),scroller=panelRoot.querySelector('.panel-scroll');
  const pinned=()=>Math.abs(statusBar.getBoundingClientRect().bottom-panelRoot.getBoundingClientRect().bottom)<=1;
  assert(statusBar.contains($('status')) && statusBar.contains($('save-status')),'Status and save status are not in the status bar');
  assert(pinned(),'The status bar is not at the bottom of the panel');
  scroller.scrollTop=scroller.scrollHeight;await frame();assert(pinned(),'The status bar moved when the panel scrolled');
  assert(document.documentElement.scrollHeight<=innerHeight,'The page itself scrolls');
  assert($('title').getBoundingClientRect().top>=panelRoot.getBoundingClientRect().top-1,'The title bar scrolled away');
  scroller.scrollTop=0;await frame();
  report('U2: the status bar stays at the bottom of the panel while its body scrolls; the page itself does not scroll');
  assert.equal(document.querySelectorAll('.cell-head').length,0); assert.equal(document.querySelectorAll('.insertion').length,5); assert(isHidden(inputs()[0]));
  const values=notebook.result.evaluation.values.map(v=>v.text);
  cards()[0].querySelector('.cell-preview').click(); assert(document.activeElement===inputs()[0]); assert(!isHidden(inputs()[0])); key('Enter',{metaKey:true});
  assert(isHidden(inputs()[0])); assert(document.activeElement===cards()[0]); assert.deepEqual(notebook.result.evaluation.values.map(v=>v.text),values);
  const markdownSource=notebook.state.cells[0].source;
  cards()[0].querySelector('.cell-preview').click(); input(inputs()[0],'Changed prose'); key('Escape');
  assert.equal(cards()[0].querySelector('.cell-preview').textContent,'Changed prose'); key('z',{metaKey:true});
  assert.equal(notebook.state.cells[0].source,markdownSource); assert.notEqual(cards()[0].querySelector('.cell-preview').textContent,'Changed prose');
  report('Markdown click/render preserves results; undo cannot leave stale prose when automatic execution is off');
  inputs()[2].focus(); key('Escape'); assert(document.activeElement===cards()[2]); assert.deepEqual(selected(),[2]);
  key('ArrowUp'); assert.deepEqual(selected(),[1]); key('ArrowDown',{shiftKey:true}); assert.deepEqual(selected(),[1,2]); key('ArrowUp',{shiftKey:true}); assert.deepEqual(selected(),[1]); key('ArrowUp',{shiftKey:true}); assert.deepEqual(selected(),[0,1]);
  key('ArrowDown',{isComposing:true}); assert.deepEqual(selected(),[0,1]);
  key('a',{metaKey:true}); assert.equal(selected().length,4);
  const prior=notebook.state.cells.map(c=>c.key), sources=notebook.state.cells.map(c=>c.source);
  const copied=clipboard('copy'); assert(copied.event.defaultPrevented); assert.equal(decodeCells(copied.data.getData(cellMime)).length,4);
  const cut=clipboard('cut'); assert.equal(cards().length,0); assert(document.activeElement===$('notebook'));
  clipboard('paste',cut.data); assert.equal(cards().length,4); assert.deepEqual(notebook.state.cells.map(c=>c.source),sources); assert(notebook.state.cells.every(c=>!prior.includes(c.key))); assert.equal(selected().length,4);
  key('z',{metaKey:true}); assert.equal(cards().length,0); key('z',{metaKey:true}); assert.deepEqual(notebook.state.cells.map(c=>c.key),prior);
  report('Esc/arrows/Shift-arrows and copy/cut/paste work across a whole notebook; each structural edit is undoable');
  inputs()[1].focus(); await new Promise(requestAnimationFrame);
  const textArrow=key('ArrowDown',{shiftKey:true}), textAll=key('a',{metaKey:true}), textCopy=clipboard('copy');
  assert(textArrow.defaultPrevented); assert(textAll.defaultPrevented); assert(document.activeElement===inputs()[1]); assert.equal(textCopy.data.getData('text/plain'),source(inputs()[1])); assert.deepEqual(selected(),[1]);
  key('Escape'); const text=new DataTransfer(); text.setData('text/plain','42'); clipboard('paste',text); assert.equal(source(inputs()[2]),'42'); assert.deepEqual(selected(),[2]); key('z',{metaKey:true});
  report('text selection keeps editor shortcuts; plain text pasted in cell mode creates one code cell after the selection');
  // Cut must be atomic with respect to clipboard write failure.
  inputs()[1].focus(); key('Escape'); const failure=new Event('cut',{bubbles:true,cancelable:true}); Object.defineProperty(failure,'clipboardData',{value:{setData(){throw new Error('denied');}}}); document.activeElement.dispatchEvent(failure); assert.equal(cards().length,4); assert.match($('notice').textContent,/kept/);
  report('clipboard failure never deletes selected cells');
  // Empty and hidden generated-cell boundaries must behave exactly like visible positions.
  fixture(notebook,s=>{s.cells.push(makeCell('generated',''));});
  document.querySelector('[aria-label="Insert code cell at start"]').click(); assert(document.activeElement===inputs()[0]); input(inputs()[0],'100');
  document.querySelector('[aria-label="Insert markdown cell after cell 2"]').click(); assert.equal(notebook.state.cells[2].kind,'markdown'); input(inputs()[2],'# Inserted'); key('Enter',{metaKey:true}); await until(()=>cards()[2].querySelector('h1')?.textContent==='Inserted');
  assert(isHidden(inputs()[2])); assert(document.activeElement===cards()[2]);
  document.querySelector(`[aria-label="Insert code cell after cell ${cards().length}"]`).click(); assert.equal(notebook.state.cells.at(-1).kind,'generated'); assert.equal(notebook.state.cells.at(-2).kind,'code');
  report('insertion works before, between and after cells; generated code stays hidden; edited Markdown renders');
  input(document.activeElement,'9'); key('Escape'); key('a'); assert(document.activeElement===inputs().at(-2)); key('Escape'); key('b'); assert(document.activeElement===inputs().at(-2));
  key('Escape'); key('Delete'); assert(document.activeElement===cards().at(-1));
  key('?',{shiftKey:true}); assert($('shortcuts-dialog').open); $('shortcuts-dialog').querySelector('[data-close]').click(); assert(!$('shortcuts-dialog').open);
  const countBefore=cards().length; inputs()[0].focus(); input(inputs()[0],'101'); key('Enter',{shiftKey:true}); assert(document.activeElement===cards()[1]); await until(()=>notebook.result!==null);
  inputs()[0].focus(); key('Enter',{altKey:true}); assert.equal(cards().length,countBefore+1); assert(document.activeElement===inputs()[1]); await until(()=>notebook.result!==null);
  report('A/B, delete, help, Shift+Enter and Alt+Enter preserve focus and expected insertion positions');
  const menu=cards()[0].querySelector('details'); menu.open=true; const summary=menu.querySelector('summary'); summary.focus(); key('Escape'); assert(!menu.open); assert(document.activeElement===summary);
  $('title').focus(); const titleKey=key('a',{metaKey:true}); assert(!titleKey.defaultPrevented);
  report('menus dismiss with Escape and title controls keep native keyboard behavior');
  // Test the same page inside both wide and compact viewport fixtures.
  assert(document.documentElement.scrollWidth <= innerWidth, 'Notebook overflowed the viewport');
  for (const id of ['document-menu','edit-menu','view-menu','help-menu']) {
    const popup=$(id); popup.open=true; const rect=popup.querySelector('.menu-panel').getBoundingClientRect();
    assert(rect.left >= 0 && rect.right <= innerWidth, `${id} overflowed the viewport`); popup.open=false;
  }
  const cellPopup=cards()[0].querySelector('details'); cellPopup.open=true; const cellRect=cellPopup.querySelector('.menu-panel').getBoundingClientRect();
  assert(cellRect.left >= 0 && cellRect.right <= innerWidth, 'Cell menu overflowed the viewport'); cellPopup.open=false;
  report('document controls and menus fit the current viewport');
  // Hit testing the full rectangle also covers the gap that used to break :hover.
  fixture(notebook,s=>{s.cells=[makeCell('code','1'),makeCell('markdown','A short note.'),makeCell('markdown','')];});
  cards()[0].querySelector('.gutter').click(); $('title').focus();
  for (const collapsed of [false,true]) {
    fixture(notebook,s=>{s.cells[1].collapsed=collapsed;});
    assert.equal(cards()[1].querySelector('.cell-preview').hidden,collapsed);
    assert.equal(cards()[1].querySelector('.expand-cell').hidden,!collapsed);
    assert.equal(cards()[1].querySelector('.cell-disclosure').getAttribute('aria-expanded'),String(!collapsed));
    for (const card of cards().slice(1)) {
      card.scrollIntoView({block:'center'}); await new Promise(resolve=>requestAnimationFrame(resolve));
      const rect=card.getBoundingClientRect(), body=card.querySelector('.cell-body').getBoundingClientRect(), tools=card.querySelector('.cell-tools').getBoundingClientRect();
      assert(tools.left>=rect.left && tools.right<=rect.right && tools.top>=rect.top && tools.bottom<=rect.bottom,'Cell hover box excludes its action buttons');
      const gap=(body.right+tools.left)/2;
      for (const x of [body.right-1,gap,tools.right-1]) for (const y of [rect.top+1,(tools.top+tools.bottom)/2,rect.bottom-1]) {
        assert(card.contains(document.elementFromPoint(x,y)),'Pointer path leaves the cell hover rectangle');
      }
    }
  }
  assert(document.documentElement.scrollWidth<=innerWidth,'Expanded hover area overflowed the viewport');
  report('short, empty and collapsed Markdown cells include their tools and intervening space in one continuous hover rectangle');
  const selectRange = (from, to=from) => {
    cards()[from].querySelector('.gutter').click();
    if (to !== from) cards()[to].querySelector('.gutter').dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
  };
  const menuButton = (index, label) => {
    const button = [...cards()[index].querySelectorAll('.menu-panel button')].find(b=>b.textContent===label);
    assert(button, `Missing cell action: ${label}`); return button;
  };
  const cellAction = (index, label) => {
    const popup=cards()[index].querySelector('details'); popup.querySelector('summary').click();
    const rect=popup.querySelector('.menu-panel').getBoundingClientRect();
    assert(rect.left>=0 && rect.right<=innerWidth,'Group menu overflowed the viewport');
    const action=menuButton(index,label); assert(!action.disabled,`Disabled cell action: ${label}`); action.focus(); action.click();
  };
  const groupCells=['a','b','c','d'].map(name=>makeCell('code',`${name} = 1`));
  const generatedCells=Array.from({length:3},()=>makeCell('generated',''));
  const groupOrder=()=>notebook.state.cells.filter(c=>c.kind!=='generated').map(c=>c.key);
  const originalOrder=groupCells.map(c=>c.key);
  fixture(notebook,s=>{s.cells=[generatedCells[0],groupCells[0],groupCells[1],generatedCells[1],groupCells[2],groupCells[3],generatedCells[2]];});
  assert(!document.querySelector('[aria-label="Edit source"]'));
  selectRange(1,2); cellAction(1,'Move 2 cells up');
  assert.deepEqual(groupOrder(),[originalOrder[1],originalOrder[2],originalOrder[0],originalOrder[3]]);
  assert.deepEqual(selected(),[0,1]); assert(document.activeElement===cards()[1]);
  assert(menuButton(0,'Move 2 cells up').disabled); assert(menuButton(1,'Move 2 cells up').disabled);
  cellAction(0,'Move 2 cells down'); assert.deepEqual(groupOrder(),originalOrder); assert.deepEqual(selected(),[1,2]);
  selectRange(2,1); cellAction(2,'Move 2 cells down');
  assert.deepEqual(groupOrder(),[originalOrder[0],originalOrder[3],originalOrder[1],originalOrder[2]]);
  assert.deepEqual(selected(),[2,3]); assert(document.activeElement===cards()[2]);
  assert(menuButton(2,'Move 2 cells down').disabled); assert(menuButton(3,'Move 2 cells down').disabled);
  cellAction(3,'Move 2 cells up'); assert.deepEqual(groupOrder(),originalOrder);
  assert.deepEqual(selected(),[1,2]); assert(document.activeElement===cards()[1]);
  key('z',{metaKey:true}); assert.deepEqual(groupOrder(),[originalOrder[0],originalOrder[3],originalOrder[1],originalOrder[2]]);
  key('z',{metaKey:true,shiftKey:true}); assert.deepEqual(groupOrder(),originalOrder);
  assert.deepEqual([0,3,6].map(i=>notebook.state.cells[i].key),generatedCells.map(c=>c.key));
  assertCellNumbers();
  report('cell menus move selected ranges as one undoable block, preserve both selection directions and skip hidden generated cells');
  selectRange(0,3); assert(menuButton(2,'Move 4 cells up').disabled); assert(menuButton(1,'Move 4 cells down').disabled);
  selectRange(1,2); cellAction(0,'Move down');
  assert.deepEqual(groupOrder(),[originalOrder[1],originalOrder[0],originalOrder[2],originalOrder[3]]);
  assert.deepEqual(selected(),[1]); assert(document.activeElement===cards()[1]);
  assert(menuButton(3,'Merge with next').disabled);
  report('group boundaries disable movement; a menu outside the selection acts only on its own cell');
  fixture(notebook,s=>{s.cells=[makeCell('code','a = 1'),makeCell('markdown','# Notes'),makeCell('code','b = 2')];});
  selectRange(0); cellAction(0,'Collapse source'); assert(isHidden(inputs()[0]));
  selectRange(0,2); cellAction(1,'Collapse 3 cells');
  assert(notebook.state.cells.every(c=>c.collapsed)); assert(inputs().every(isHidden));
  assert.deepEqual(selected(),[0,1,2]); assert(document.activeElement===cards()[2]);
  await notebook.persist(); assert((await store.get(notebook.state.id)).cells.every(c=>c.collapsed));
  // Revealing a collapsed editor must not change the saved preference.
  cards()[0].querySelector('.expand-cell').click(); assert(!isHidden(inputs()[0]));
  assert(notebook.state.cells[0].collapsed); key('Escape'); assert(isHidden(inputs()[0]));
  cards()[0].querySelector('.expand-cell').click(); $('title').focus();
  await until(()=>isHidden(inputs()[0])); assert(document.activeElement===$('title'));
  cards()[0].querySelector('.expand-cell').click();
  const firstEditor=editorFor(inputs()[0]);firstEditor.view.dispatch({selection:{anchor:firstEditor.source.length}});
  key('ArrowDown'); assert(document.activeElement===inputs()[1]); assert(isHidden(inputs()[0])); assert(!isHidden(inputs()[1]));
  await Promise.resolve(); assert(!isHidden(inputs()[1]));
  key('Escape'); assert(isHidden(inputs()[1]));
  assert(cards()[1].querySelector('.cell-preview').hidden);
  assert(!cards()[1].querySelector('.expand-cell').hidden);
  cards()[1].querySelector('.expand-cell').click(); key('Enter',{metaKey:true}); assert(isHidden(inputs()[1]));
  await notebook.persist(); assert((await store.get(notebook.state.id)).cells.every(c=>c.collapsed));
  report('collapsed sources reveal temporarily and re-collapse on Escape, blur, keyboard exit and Markdown run without changing saved preferences');
  selectRange(0,2);
  cellAction(0,'Expand 3 cells'); assert(notebook.state.cells.every(c=>!c.collapsed));
  assert(!isHidden(inputs()[0]) && !isHidden(inputs()[2])); assert(!cards()[1].querySelector('.cell-preview').hidden);
  assert.deepEqual(selected(),[0,1,2]); assert(document.activeElement===cards()[2]);
  cellAction(2,'Merge 3 cells'); await until(()=>$('notice').textContent.includes('same type')); assert.equal(cards().length,3);
  report('mixed selections collapse and expand both code and Markdown');
  for(const card of cards()) {
    const toggle=card.querySelector('.cell-disclosure');assert(toggle);assert.equal(toggle.getAttribute('aria-expanded'),'true');
    toggle.click();assert.equal(toggle.getAttribute('aria-expanded'),'false');assert.equal(document.activeElement,toggle);
    assert(!card.querySelector('.expand-cell').hidden);
    toggle.click();assert.equal(toggle.getAttribute('aria-expanded'),'true');
  }
  assert(!cards()[1].querySelector('.cell-preview').hidden);
  report('every cell has a persistent keyboard-focusable disclosure control, including rendered Markdown');
  fixture(notebook,s=>{s.cells=[...['a','b','c','d'].map(name=>makeCell('code',`${name} = 1`))];});
  selectRange(1,3); const beforeMerge=notebook.state.cells.map(c=>c.key);
  cellAction(2,'Merge 3 cells'); await until(()=>cards().length===2); assert.equal(source(inputs()[1]),'b = 1\nc = 1\nd = 1');
  assert.deepEqual(selected(),[1]); assert(document.activeElement===cards()[1]);
  key('z',{metaKey:true}); assert.deepEqual(notebook.state.cells.map(c=>c.key),beforeMerge);
  selectRange(0); cellAction(0,'Merge with next'); await until(()=>cards().length===3); assert.equal(source(inputs()[0]),'a = 1\nb = 1');
  fixture(notebook,s=>{s.cells[0].attributes='id=first';s.cells[1].attributes='id=second';});
  selectRange(0,1); cellAction(0,'Merge 2 cells'); await until(()=>$('notice').textContent.includes('separate attributes')); assert.equal(cards().length,3);
  report('menu merge combines exactly the selected cells in document order, supports undo and retains attribute protection and single-cell behavior');
  const expressionSources=['# Résumé 🙂\na = 3\na # previous value\n# Keep this note','b = a + 1\n{\n    dbg b\n    b\n}','a + b'];
  fixture(notebook,s=>{s.cells=expressionSources.map(text=>makeCell('code',text));});
  selectRange(2,0); cellAction(1,'Merge 3 cells'); await until(()=>cards().length===1);
  const mergedExpressions='# Résumé 🙂\na = 3\n# a # previous value\n# Keep this note\nb = a + 1\n# {\n#     dbg b\n#     b\n# }\na + b';
  assert.equal(source(inputs()[0]),mergedExpressions);
  await notebook.run(); assert.equal(notebook.result.status,'ok'); assert.deepEqual(notebook.result.evaluation.values.map(v=>v.text),['7.0']);
  assert.deepEqual(notebook.result.evaluation.events,[]);
  key('z',{metaKey:true}); assert.deepEqual(notebook.state.cells.map(c=>c.source),expressionSources);
  key('z',{metaKey:true,shiftKey:true}); assert.equal(source(inputs()[0]),mergedExpressions);
  report('group merge comments complete earlier expressions, preserves Unicode and notes, keeps only the last value and restores exact sources with undo');
  fixture(notebook,s=>{s.cells=[makeCell('code','1 + 1'),makeCell('code','2 + 2')];});
  selectRange(0); key('m',{shiftKey:true}); await until(()=>cards().length===1);
  assert.equal(source(inputs()[0]),'# 1 + 1\n2 + 2'); await notebook.run(); assert.equal(notebook.result.evaluation.values[0].text,'4.0');
  fixture(notebook,s=>{s.cells=[makeCell('code','a = 1\na'),makeCell('code','b = a + 1')];});
  selectRange(0); cellAction(0,'Merge with next'); await until(()=>cards().length===1);
  assert.equal(source(inputs()[0]),'a = 1\n# a\nb = a + 1'); await notebook.run(); assert.equal(notebook.result.status,'ok'); assert.deepEqual(notebook.result.evaluation.values,[]);
  fixture(notebook,s=>{s.cells=[makeCell('code','increment = |x| {\n    x + 1\n}'),makeCell('code','increment(2)')];});
  selectRange(0); cellAction(0,'Merge with next'); await until(()=>cards().length===1);
  assert.equal(source(inputs()[0]),'increment = |x| {\n    x + 1\n}\nincrement(2)'); await notebook.run(); assert.equal(notebook.result.status,'ok'); assert.equal(notebook.result.evaluation.values[0].text,'3.0');
  report('keyboard and single-cell merge keep the final cell unchanged even without an output, and preserve multiline definitions');
  fixture(notebook,s=>{s.cells=[makeCell('markdown','# First\nSome prose.'),makeCell('markdown','# Last\nMore prose.')];});
  selectRange(0,1); cellAction(0,'Merge 2 cells'); assert.equal(source(inputs()[0]),'# First\nSome prose.\n# Last\nMore prose.');
  await notebook.open('# %%\na = 3\na # => saved\n\n# %%\nb = a + 1\nb\n','merge.roc'); notebook.setAuto(false);
  assert(notebook.state.sourceCurrent); const importedSources=notebook.state.cells.map(c=>c.source);
  selectRange(0); cellAction(0,'Merge with next'); await until(()=>cards().length===1);
  assert(source(inputs()[0]).includes('a = 3\n# a # => saved'));
  await notebook.run(); assert.equal(notebook.result.status,'ok'); assert.equal(notebook.result.evaluation.values[0].text,'4.0');
  key('z',{metaKey:true}); assert.deepEqual(notebook.state.cells.map(c=>c.source),importedSources);
  report('Markdown merges remain literal; imported Roc with saved snapshots uses current editable spans and stays runnable');
  // Navigation fixtures deliberately mix short lines, tabs, Unicode and cell kinds.
  fixture(notebook,s=>{s.preamble='app [main!] {}';s.cells=[makeCell('code','abcdefghij\nx\nabcdefghij'),makeCell('markdown','first line\nsecond line'),makeCell('code','0123456789\nlast line')];});
  const viewAt=i=>editorFor(inputs()[i]).view;
  const setCursor=(i,line,column)=>{const view=viewAt(i);inputs()[i].focus();view.dispatch({selection:{anchor:view.state.doc.line(line).from+column}});};
  const at=i=>{const view=viewAt(i),r=view.state.selection.main,l=view.state.doc.lineAt(r.head);return [l.number,r.head-l.from];};
  const measure=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  setCursor(0,1,7);await measure();key('ArrowDown');assert.deepEqual(at(0),[2,1]);key('ArrowDown');assert.deepEqual(at(0),[3,7]);
  key('ArrowDown');await measure();assert(document.activeElement===inputs()[1]);assert.deepEqual(at(1),[1,7]);assert(!isHidden(inputs()[1]));
  key('ArrowUp');await measure();assert(document.activeElement===inputs()[0]);assert.deepEqual(at(0),[3,7]);
  // Rapid navigation must retain its column after delayed highlighting/painting.
  for(let repeat=0;repeat<4;repeat++) {
    key('ArrowUp');key('ArrowUp');await measure();assert.deepEqual(at(0),[1,7]);
    key('ArrowDown');key('ArrowDown');await measure();assert.deepEqual(at(0),[3,7]);
  }
  // Separate synthetic key presses so CodeMirror and the browser can settle
  // their DOM selection before focus moves to another editor.
  key('ArrowUp');await measure();key('ArrowUp');await measure();assert.deepEqual(at(0),[1,7]);
  // Exercise an idle, fully collapsed header as well as the return trip.

  const headerView=editorFor(document.querySelector('[data-part="app-header-source"] .cm-content')).view;
  document.querySelector('[data-part="app-header"]').open=false;headerView.requestMeasure();await measure();
  assert.deepEqual(at(0),[1,7]);key('ArrowUp');await measure();
  const header=editorFor(document.querySelector('[data-part="app-header-source"] .cm-content'));
  assert(document.activeElement===header.element,`Expected header focus; got ${document.activeElement.outerHTML.slice(0,250)}`);assert(document.querySelector('[data-part="app-header"]').open);
  const headerGoal=header.view.state.selection.main.goalColumn;
  assert.equal(header.view.state.selection.main.head,7);
  key('ArrowDown');await measure();assert(document.activeElement===inputs()[0]);assert(at(0)[1]===7,`Column ${at(0)} header goal ${headerGoal}, cell goal ${viewAt(0).state.selection.main.goalColumn}`);
  key('Escape');key('ArrowUp');assert(document.activeElement===document.querySelector('[data-part="app-header"] > summary'));
  key('Enter');assert(document.activeElement===header.element,`Expected header focus; got ${document.activeElement.outerHTML.slice(0,250)}`);key('Escape');key('ArrowDown');assert(document.activeElement===cards()[0]);
  report('App header joins editor boundary navigation and cell selection in both directions');
  report('vertical motion keeps its goal through short lines and crosses both code and Markdown cell boundaries');
  // Highlighting may arrive after the user moves the caret or selects text.
  // Wrapping/unwrapping text nodes must not let Chrome collapse that selection.
  const highlighted=editorFor(inputs()[0]);
  highlighted.highlight(highlighted.source,[]);await measure();
  setCursor(0,3,7);await measure();key('ArrowUp');key('ArrowUp');
  const beforeHighlight=highlighted.view.state.selection;
  queueMicrotask(()=>highlighted.highlight(highlighted.source,[{from:0,to:10,kind:'variable'},{from:11,to:12,kind:'variable'},{from:13,to:23,kind:'variable'}]));
  await measure();assert(highlighted.view.state.selection.eq(beforeHighlight),'A late highlight response moved the caret after arrow navigation');
  for(const ranges of [EditorSelection.single(7),EditorSelection.single(9,2),EditorSelection.create([EditorSelection.cursor(7),EditorSelection.cursor(20)],1)]) {
    highlighted.focus();highlighted.view.dispatch({selection:ranges});
    for(const spans of [[{from:0,to:10,kind:'variable'},{from:13,to:23,kind:'variable'}],[]]) {
      const expected=highlighted.view.state.selection;
      highlighted.highlight(highlighted.source,spans);await measure();
      assert(highlighted.view.state.selection.eq(expected),'Syntax highlighting changed the caret or selection');
    }
  }
  report('asynchronous syntax highlighting preserves the caret, reversed selections and multiple cursors');
  // Tab expansion and Unicode use the editor engine’s horizontal geometry.
  input(inputs()[0],'\tabcdefgh\nabcdefghijklm');setCursor(0,1,4);await measure();key('ArrowDown');assert.deepEqual(at(0),[2,7]);key('ArrowUp');assert.deepEqual(at(0),[1,4]);
  input(inputs()[0],'🙂abcdefgh\nabcdefghijklm');setCursor(0,1,7);await measure();const goalX=viewAt(0).coordsAtPos(viewAt(0).state.selection.main.head).left;key('ArrowDown');assert(Math.abs(viewAt(0).coordsAtPos(viewAt(0).state.selection.main.head).left-goalX)<viewAt(0).defaultCharacterWidth);
  input(inputs()[0],'aé猫🙂z');
  for (const [column, expected] of [[1,0],[2,1],[3,1],[4,2],[6,2],[7,3],[8,3],[10,3],[11,5],[100,6]]) {
    highlighted.goTo(1,column,true);
    assert.deepEqual(at(0),[1,expected]);
  }
  report('column tracking respects tab stops, Unicode visual positions and diagnostic byte offsets');
  input(inputs()[0],'abcdefghij\nx\nabcdefghij');setCursor(0,1,7);await measure();key('PageDown');assert.deepEqual(at(0),[3,7]);key('PageDown');await measure();assert.deepEqual(at(1),[1,7]);key('PageUp');await measure();assert.deepEqual(at(0),[3,7]);key('ArrowUp',{metaKey:true});assert.deepEqual(at(0),[1,7]);
  input(inputs()[0],Array.from({length:100},()=> 'abcdefghij').join('\n'));setCursor(0,1,7);await measure();key('PageDown');const pageLine=at(0)[0];assert(pageLine>2 && pageLine<100);assert.equal(at(0)[1],7);key('ArrowDown',{metaKey:true});await measure();assert.deepEqual(at(0),[100,7]);key('ArrowDown',{metaKey:true});await measure();assert(document.activeElement===inputs()[1]);assert.deepEqual(at(1),[1,7]);key('ArrowUp',{metaKey:true});await measure();assert.deepEqual(at(0),[100,7]);key('ArrowUp',{metaKey:true});await measure();assert.deepEqual(at(0),[1,7]);
  report('Page keys move by a viewport; Cmd+Up/Down jump to cell edges and cross cells at boundaries, preserving columns');
  const multiView = viewAt(0), columns = [1, 3, 6];
  multiView.dispatch({selection:EditorSelection.create(columns.map(col => EditorSelection.cursor(col)), 1), scrollIntoView:true});
  await measure();
  const checkCursors = row => {
    const {doc, selection} = multiView.state, start = doc.line(row).from;
    assert.equal(selection.mainIndex, 1);
    assert.deepEqual(selection.ranges.map(range => range.head - start), columns);
  };
  key('ArrowDown');await measure();checkCursors(2);
  assert(multiView.viewport.to < multiView.state.doc.line(100).from, 'Last line must begin offscreen');
  key('ArrowDown',{metaKey:true});await measure();checkCursors(100);
  key('ArrowUp',{metaKey:true});await measure();checkCursors(1);
  report('Each cursor retains its own column and the primary cursor survives an offscreen round trip');
  input(inputs()[0],'abcdefghij\nx\nlast full line');setCursor(0,1,4);await measure();key('ArrowDown',{metaKey:true,shiftKey:true});await measure();
  assert.equal(viewAt(0).state.selection.main.anchor,4);assert.equal(viewAt(0).state.selection.main.head,viewAt(0).state.doc.length);
  setCursor(0,3,4);key('PageUp',{shiftKey:true});await measure();assert.equal(viewAt(0).state.selection.main.head,0);
  setCursor(0,1,4);key('ArrowDown',{shiftKey:true});key('ArrowDown',{shiftKey:true});assert.deepEqual(at(0),[3,4]);
  report('Shift page/Cmd selections include the entire boundary line; ordinary Shift arrows preserve their column');
  // After collapsing the selection to the short line, measure a new goal.
  setCursor(0,1,7);key('ArrowDown',{shiftKey:true});key('ArrowDown');await measure();
  assert.deepEqual(at(0),[2,1]);key('ArrowDown');await measure();
  assert.deepEqual(at(0),[3,1]);
  report('collapsing a selection resets its goal to the chosen endpoint');
  input(inputs()[0],'    value = 42');
  for(const [column,expected] of [[10,4],[4,0],[2,0],[0,4]]) {setCursor(0,1,column);key('Home');assert.deepEqual(at(0),[1,expected]);}
  setCursor(0,1,10);key('ArrowLeft',{metaKey:true});assert.deepEqual(at(0),[1,4]);key('Home',{shiftKey:true});assert.equal(viewAt(0).state.selection.main.from,0);assert.equal(viewAt(0).state.selection.main.to,4);
  report('Home and Cmd+Left toggle indentation/start correctly, including Shift selection');
  input(inputs()[0],'foo + foo + foo');setCursor(0,1,1);key('d',{metaKey:true});key('d',{metaKey:true});assert.equal(viewAt(0).state.selection.ranges.length,2);
  const v=viewAt(0);v.dispatch(v.state.replaceSelection('bar'),{userEvent:'input'});assert.equal(source(inputs()[0]),'bar + bar + foo');key('z',{metaKey:true});assert.equal(source(inputs()[0]),'foo + foo + foo');assert.equal(viewAt(0).state.selection.ranges.length,2);key('z',{metaKey:true,shiftKey:true});assert.equal(source(inputs()[0]),'bar + bar + foo');
  input(inputs()[0],'aaaa\nbbbb\ncccc');setCursor(0,2,2);await measure();key('ArrowUp',{metaKey:true,altKey:true});key('ArrowDown',{metaKey:true,altKey:true});assert(viewAt(0).state.selection.ranges.length>=2);
  report('multiple cursors and occurrence selection edit together; undo/redo restores text and cursor ranges');
  input(inputs()[0],'name = "🙂 # string"\n# comment\nif True { 42 } else { 0 }');
  await until(()=>cards()[0].querySelector('.tok-keyword') && cards()[0].querySelector('.tok-comment'));
  assert.equal([...cards()[0].querySelectorAll('.tok-comment')].map(n=>n.textContent).join(''),'# comment');assert([...cards()[0].querySelectorAll('.tok-string')].some(n=>n.textContent.includes('🙂 # string')));
  input(inputs()[0],'only = 123');await until(()=>cards()[0].querySelector('.tok-number')?.textContent==='123');assert(!cards()[0].querySelector('.tok-comment'));assert(!cards()[0].querySelector('.tok-string'));
  key('Escape');key('ArrowDown');key('Enter');input(inputs()[1],'# Heading\n**bold** and *emphasis*\n\n```roc\nanswer = 42\n```');await measure();await until(()=>cards()[1].querySelector('.tok-heading') && cards()[1].querySelector('.tok-number'));
  assert(cards()[1].querySelector('.tok-strong'));assert(cards()[1].querySelector('.tok-emphasis'));
  report('Roc highlighting uses compiler spans, protects strings/comments and Unicode, drops stale colors; Markdown includes Roc fences');
  key('Escape');assert(document.activeElement===cards()[1]);assert(isHidden(inputs()[1]));key('Enter');assert(document.activeElement===inputs()[1]);
  const before=notebook.state.cells.length;key('ArrowUp',{isComposing:true});assert.equal(notebook.state.cells.length,before);assert(document.activeElement===inputs()[1]);
  report('enhanced editors retain notebook Escape/Enter modes and IME guards');
  const commentSource='  alpha = 1\n    beta = 2\nlast = 3';
  fixture(notebook,s=>{s.cells=[makeCell('code',commentSource),makeCell('markdown','First line\nSecond line')];});
  setCursor(0,1,7); assert(key('/',{metaKey:true}).defaultPrevented);
  assert.equal(source(inputs()[0]),'  # alpha = 1\n    beta = 2\nlast = 3');
  key('/',{metaKey:true}); assert.equal(source(inputs()[0]),commentSource); assert(document.activeElement===inputs()[0]);
  viewAt(0).dispatch({selection:{anchor:2,head:viewAt(0).state.doc.line(3).from}}); key('/',{metaKey:true});
  assert.equal(source(inputs()[0]),'  # alpha = 1\n  #   beta = 2\nlast = 3');
  key('/',{metaKey:true}); assert.equal(source(inputs()[0]),commentSource);
  viewAt(0).dispatch({selection:EditorSelection.create([EditorSelection.cursor(3),EditorSelection.cursor(viewAt(0).state.doc.line(3).from+2)])});
  key('/',{metaKey:true}); assert.equal(source(inputs()[0]),'  # alpha = 1\n    beta = 2\n# last = 3');
  key('z',{metaKey:true}); assert.equal(source(inputs()[0]),commentSource); assert.equal(viewAt(0).state.selection.ranges.length,2);
  key('z',{metaKey:true,shiftKey:true}); assert.equal(source(inputs()[0]),'  # alpha = 1\n    beta = 2\n# last = 3');
  key('/',{metaKey:true}); assert.equal(source(inputs()[0]),commentSource);
  report('Cmd+/ toggles current or selected Roc lines, preserves indentation and selection boundaries, and supports multiple cursors and undo/redo');
  cards()[1].querySelector('.cell-preview').click(); setCursor(1,1,4); key('/',{metaKey:true});
  assert.equal(source(inputs()[1]),'<!-- First line -->\nSecond line'); key('/',{metaKey:true});
  viewAt(1).dispatch({selection:{anchor:0,head:viewAt(1).state.doc.length}}); key('/',{metaKey:true});
  assert.equal(source(inputs()[1]),'<!-- First line\nSecond line -->'); key('/',{metaKey:true});
  assert.equal(source(inputs()[1]),'First line\nSecond line');
  const cellKind=cards()[1].querySelector('.cell-kind'); cellKind.value='code'; cellKind.dispatchEvent(new Event('change'));
  input(inputs()[1],'x = 1'); key('/',{metaKey:true}); assert.equal(source(inputs()[1]),'# x = 1');
  cellKind.value='markdown'; cellKind.dispatchEvent(new Event('change')); input(inputs()[1],'Paragraph'); key('/',{metaKey:true});
  assert.equal(source(inputs()[1]),'<!-- Paragraph -->');
  report('comment toggling uses Markdown comments for prose and switches syntax when a cell changes kind');
  fixture(notebook,s=>{s.cells=[makeCell('code','alpha = 1\nbeta = 2'),makeCell('markdown','# Notes')];});
  setCursor(0,2,0);key('-',{metaKey:true,shiftKey:true});assert.equal(cards().length,3);assert.equal(source(inputs()[1]),'beta = 2');assert(document.activeElement===inputs()[1]);
  key('z',{metaKey:true});assert.equal(cards().length,2);assert.equal(source(inputs()[0]),'alpha = 1\nbeta = 2');
  setCursor(0,2,0);key('-',{metaKey:true,shiftKey:true});key('Escape');key('ArrowUp',{shiftKey:true});key('m',{shiftKey:true});await until(()=>cards().length===2);assert.match(source(inputs()[0]),/alpha = 1\s+beta = 2/);
  key('ArrowDown',{shiftKey:true});key('m',{shiftKey:true});await until(()=>$('notice').textContent.includes('same type'));assert.equal(cards().length,2);
  report('split and merge are undoable; mixed cell kinds are kept intact');
  key('f',{metaKey:true});assert(!$('find-bar').hidden);
  $('find-query').value='beta';$('find-query').dispatchEvent(new Event('input'));
  await until(()=>$('find-results').textContent==='1 of 1');await measure();
  assert.equal(viewAt(0).state.sliceDoc(viewAt(0).state.selection.main.from,viewAt(0).state.selection.main.to),'beta');
  // A composition can start before the search worker returns. Neither
  // old offsets nor a new query can authorize a replacement meanwhile.
  $('find-query').dispatchEvent(new Event('input'));
  notebook.composition(true);
  const beforeComposition = notebook.state.revision;
  $('replace-query').value='gamma';$('replace-query').dispatchEvent(new Event('input'));
  assert($('replace-all').disabled);
  $('replace-all').click();
  assert.equal(notebook.state.revision, beforeComposition);
  assert.match(source(inputs()[0]), /beta = 2/);
  notebook.composition(false);
  await until(() => $('find-results').textContent === '1 of 1' && !$('replace-all').disabled);
  report('pending editor input cancels search and replacement resumes on the committed revision');
  $('replace-all').click();
  await until(()=>$('find-results').textContent==='No matches');assert.match(source(inputs()[0]),/gamma = 2/);
  $('find-close').click();assert($('find-bar').hidden);key('z',{metaKey:true});assert.match(source(inputs()[0]),/beta = 2/);
  key('f',{metaKey:true,shiftKey:true});assert(!$('find-bar').hidden);key('Escape');assert($('find-bar').hidden);
  report('notebook Find & Replace navigates, replaces, undoes and closes with either search shortcut');
  fixture(notebook,s=>{s.cells=[makeCell('code','a'.repeat(1024))];});
  inputs()[0].focus(); key('f',{metaKey:true});
  $('find-regex').checked=true; $('find-query').value='a'; $('replace-query').value='$`';
  $('find-query').dispatchEvent(new Event('input'));
  const beforeReplacement=notebook.state.revision;
  await until(()=>$('find-results').textContent.includes('256 KiB'));
  assert($('replace-all').disabled);
  $('replace-all').click();
  assert.equal(notebook.state.revision,beforeReplacement);
  assert.equal(source(inputs()[0]),'a'.repeat(1024));
  $('find-regex').checked=false; $('replace-query').value=''; $('find-close').click();
  report('the search worker rejects oversized prefix expansion before any replacement or history entry');
  fixture(notebook,s=>{s.cells=Array.from({length:24},(_,i)=>makeCell('code',`value_${i} = ${i}`));});
  inputs().at(-1).focus();key('f',{metaKey:true});
  $('find-query').value='value_23';$('find-query').dispatchEvent(new Event('input'));
  await until(()=>$('find-results').textContent==='1 of 1');await measure();
  const searchScroller=$('find-bar').closest('.panel-scroll');
  searchScroller.scrollTop=searchScroller.scrollHeight;await measure();
  const searchBounds=$('find-bar').getBoundingClientRect(),titleBounds=$('title-bar').getBoundingClientRect();
  assert(searchScroller.scrollTop>searchScroller.clientHeight,'Search regression needs more than one page');
  assert(searchBounds.top>=titleBounds.bottom-1,'Sticky title overlaps search');
  assert(searchBounds.bottom<=searchScroller.getBoundingClientRect().bottom,'Search extends below the panel');
  for(const id of ['find-query','replace-query'])assert($(id).getBoundingClientRect().top>=titleBounds.bottom-1,'Search row is hidden');
  $('find-close').click();
  report('Find & Replace stays fully below the sticky title when searching beyond the first page');

  fixture(notebook,s=>{s.cells=[makeCell('code','a = 3\nb')];});
  inputs()[0].focus();key('Enter',{metaKey:true});await until(()=>notebook.result?.status==='diagnostic');
  assert.equal(document.querySelectorAll('.value').length,0);
  document.querySelector('[aria-label="Insert code cell after cell 1"]').click();input(inputs()[1],'b = a + 1\na');
  assert(!$('auto').checked);assert.equal(document.querySelectorAll('.value').length,0);
  key('Enter',{metaKey:true});await until(()=>notebook.status.startsWith('Current'));
  assert.deepEqual(cards().map(c=>c.querySelector('.value pre')?.textContent),['4.0','3.0']);
  assert.equal(document.querySelectorAll('.diagnostic').length,0);
  input(inputs()[0],'a = 8\nb');assert.deepEqual(cards().map(c=>c.querySelector('.value pre')?.textContent),['4.0','3.0']);
  assert.equal(document.querySelectorAll('.value[data-stale="true"]').length,2);
  cards()[1].querySelector('[aria-label="Run cell"]').click();await until(()=>notebook.status.startsWith('Current'));
  assert.deepEqual(cards().map(c=>c.querySelector('.value pre')?.textContent),['9.0','8.0']);
  report('with Auto-run off, adding the missing b then running cell 2 refreshes both outputs; later edits propagate on manual Run');
  fixture(notebook,s=>{s.cells=[
    makeCell('code','a = 5\nout_a = {\n    dbg b\n    b + 1\n}'),
    makeCell('code','b = 10\nout_b = {\n    dbg a\n    a + 2\n}'),
  ];});
  inputs()[0].focus();key('Enter',{metaKey:true});await until(()=>notebook.status.startsWith('Current'));
  assert.deepEqual(cards().map(c=>c.querySelector('.value pre')?.textContent),['11.0','7.0']);
  cards()[1].querySelector('[aria-label="Run cell"]').click();await until(()=>notebook.status.startsWith('Current'));
  assert.deepEqual(cards().map(c=>c.querySelector('.value pre')?.textContent),['11.0','7.0']);
  inputs()[0].focus();key('Enter',{metaKey:true});await until(()=>notebook.status.startsWith('Current'));
  assert.deepEqual(cards().map(c=>c.querySelector('.value pre')?.textContent),['11.0','7.0']);
  assert.deepEqual(cards().map(c=>c.querySelector('.debug pre')?.textContent),['dbg: 10.0','dbg: 5.0']);
  assert.match($('status').textContent,/2 results/);
  report('manual Cmd+Enter and Run cell retain both mutually dependent cell outputs without duplicating debug');
  const largeSource = value => `${'# A long cell\n'.repeat(80)}out_1 = {\n    dbg ${value}\n    ${value}\n}`;
  fixture(notebook,s=>{s.cells=[makeCell('code',largeSource(21)),makeCell('code','out_2 = 84')];});await notebook.run();
  const retainedValue=cards()[0].querySelector('.value'),retainedText=retainedValue.querySelector('pre'),retainedDebug=cards()[0].querySelector('.debug');
  const currentColor=getComputedStyle(retainedText).color,spinner=retainedValue.querySelector('.output-spinner');
  assert.equal(getComputedStyle(spinner).visibility,'hidden');
  input(inputs()[0],largeSource(42));
  const updating=notebook.run();
  assert(cards()[0].querySelector('.value')===retainedValue);assert(cards()[0].querySelector('.debug')===retainedDebug);
  assert.equal(retainedText.textContent,'21.0');assert.equal(retainedValue.dataset.stale,'true');assert(!retainedValue.querySelector('.result-heading').textContent.includes('stale'));
  assert.equal(getComputedStyle(spinner).visibility,'visible');assert.equal(retainedValue.dataset.updating,'true');assert.notEqual(getComputedStyle(retainedText).color,currentColor);
  await updating;assert.equal(retainedText.textContent,'42.0');assert.equal(retainedValue.dataset.stale,'false');
  assert.equal(getComputedStyle(spinner).visibility,'hidden');assert.equal(getComputedStyle(retainedText).color,currentColor);
  notebook.setAuto(true);
  for (const value of [43,44,45]) input(inputs()[0],largeSource(value));
  await measure();assert(cards()[0].querySelector('.value')===retainedValue);assert.equal(retainedText.textContent,'42.0');
  await until(()=>notebook.result?.evaluation?.values?.[0]?.text==='45.0');notebook.setAuto(false);
  assert(cards()[0].querySelector('.value')===retainedValue);assert(cards()[0].querySelector('.value pre')===retainedText);assert(cards()[0].querySelector('.debug')===retainedDebug);
  assert.equal(retainedText.textContent,'45.0');assert.equal(retainedDebug.querySelector('pre').textContent,'dbg: 45.0');assert.equal(retainedValue.dataset.stale,'false');
  report('large-cell typing and automatic/manual reruns keep output nodes in place, mark old values stale and update them when ready');
  input(inputs()[0],largeSource('missing_name'));await notebook.run();assert.equal(notebook.result.status,'diagnostic');
  assert(cards()[0].querySelector('.value')===retainedValue);assert.equal(retainedText.textContent,'45.0');assert.equal(retainedValue.dataset.stale,'true');assert(cards()[0].querySelector('.diagnostic'));
  assert.equal(getComputedStyle(spinner).animationName,'none');assert.match(retainedValue.getAttribute('aria-label'),/earlier run, awaiting update/);
  input(inputs()[0],largeSource(46));const cancelled=notebook.run();notebook.stop();await cancelled;
  assert.equal(retainedText.textContent,'45.0');assert.equal(retainedValue.dataset.stale,'true');
  await notebook.run();assert.equal(retainedText.textContent,'46.0');assert.equal(retainedValue.dataset.stale,'false');
  assert(!cards()[0].querySelector('.diagnostic'));
  fixture(notebook,s=>{s.cells.reverse();});assert(cards()[1].querySelector('.value')===retainedValue);assert.deepEqual(cards().map(c=>c.querySelector('.value pre')?.textContent),['84.0','46.0']);
  input(inputs()[1],'answer = 0');await notebook.run();assert(!cards()[1].querySelector('.value'));assert(!cards()[1].querySelector('.debug'));
  assert.equal(cards()[0].querySelector('.value pre').textContent,'84.0');
  await notebook.recoveryCopy();assert.equal(document.querySelectorAll('.value,.debug').length,0);
  report('errors and cancellation retain labeled old outputs; cell moves keep attribution, removed outputs and document switches clear old displays');
  fixture(notebook,s=>{s.cells=[makeCell('code','a = 3\na'),makeCell('code','a + 1')];});await notebook.run();
  inputs()[0].focus();notebook.setAuto(true);input(inputs()[0],'a =');
  await until(()=>notebook.result?.status==='diagnostic');
  assert.equal(document.querySelectorAll('.diagnostic').length,0);assert(!$('status').classList.contains('error'));
  assert(cards().every(c=>!c.querySelector('.cell-meta').textContent));
  assert.deepEqual(cards().map(c=>c.querySelector('.value pre').textContent),['3.0','4.0']);
  key('Escape');assert(document.activeElement===cards()[0]);assert(document.querySelector('.diagnostic'));
  key('Enter');input(inputs()[0],'a = ');assert.equal(document.querySelectorAll('.diagnostic').length,0);
  await until(()=>notebook.result?.status==='diagnostic');assert.equal(document.querySelectorAll('.diagnostic').length,0);
  key('Enter',{metaKey:true});await until(()=>document.querySelector('.diagnostic'));
  assert(document.activeElement===inputs()[0]);assert.equal(notebook.diagnosticsDeferred,false);
  input(inputs()[0],'a = 5\na');assert.equal(document.querySelectorAll('.diagnostic').length,0);
  await until(()=>notebook.result?.evaluation?.values?.[0]?.text==='5.0');
  assert(document.activeElement===inputs()[0]);assert.deepEqual(cards().map(c=>c.querySelector('.value pre').textContent),['5.0','6.0']);
  report('automatic syntax errors stay hidden while typing; Escape and Cmd+Enter reveal them, resumed typing hides them and valid results still update');
  input(inputs()[0],'a = ');await until(()=>notebook.result?.status==='diagnostic');
  key('ArrowLeft');openSearchPanel(viewAt(0));await measure();assert(cards()[0].querySelector('.cm-search input'));
  assert.equal(document.querySelectorAll('.diagnostic').length,0);
  key('Escape');await measure();assert.equal(document.querySelectorAll('.diagnostic').length,0);
  inputs()[1].focus();await until(()=>document.querySelector('.diagnostic'));
  notebook.setAuto(false);inputs()[0].focus();input(inputs()[0],'a = 6\na');key('Escape');
  await until(()=>notebook.result?.status==='ok');assert.deepEqual(notebook.result.evaluation.values,[]);
  assert.deepEqual(cards().map(c=>c.querySelector('.value pre').textContent),['5.0','6.0']);
  cards()[1].querySelector('[aria-label="Run cell"]').click();await until(()=>notebook.result?.evaluation?.values?.[0]?.text==='6.0');
  assert.deepEqual(cards().map(c=>c.querySelector('.value pre').textContent),['6.0','7.0']);
  inputs()[0].focus();input(inputs()[0],'a = "text"\na');await until(()=>notebook.result?.status==='diagnostic');
  assert.equal(document.querySelectorAll('.diagnostic').length,0);
  inputs()[1].focus();await until(()=>document.querySelector('.diagnostic'));
  report('cell exit reveals downstream/type errors; cursor motion and cell search keep them hidden; manual exit checks without updating outputs');
  inputs()[0].focus();key('z',{metaKey:true});assert.equal(notebook.diagnosticsDeferred,true);
  key('z',{metaKey:true,shiftKey:true});assert.equal(notebook.diagnosticsDeferred,true);
  await until(()=>notebook.result?.status==='diagnostic');assert.equal(document.querySelectorAll('.diagnostic').length,0);
  key('Escape');assert(document.querySelector('.diagnostic'));
  await notebook.mode('source');const raw=$('source').querySelector('.cm-content');raw.focus();input(raw,'# %%\na =');
  await until(()=>notebook.result?.status==='diagnostic');assert.equal(document.querySelectorAll('.diagnostic').length,0);
  key('Escape');assert($('document-diagnostics').querySelector('.diagnostic'));
  raw.focus();input(raw,'# %%\nout_1 = 2');assert.equal(document.querySelectorAll('.diagnostic').length,0);
  await notebook.mode('notebook');
  report('text undo/redo and raw-source typing defer errors too; Escape reveals source diagnostics');
  fixture(notebook,s=>{s.cells=[makeCell('code','out_1 = {\n    missing_name\n}')];});await notebook.run();
  assert.equal(notebook.result.status,'diagnostic');const jump=cards()[0].querySelector('.diagnostic button');assert(jump);jump.click();await measure();assert(document.activeElement===inputs()[0]);assert.deepEqual(at(0),[2,4]);
  report('diagnostic source links focus the failing cell and exact source position');
  fixture(notebook,s=>{s.cells=[makeCell('code','width = 3\nout_area = width * 5'),makeCell('code','out_other = 7')];});await notebook.run();
  const stable=cards()[1].querySelector('.value');
  input(inputs()[0],'width = 4\nout_area = width * 5');await notebook.check();
  assert(cards()[1].querySelector('.value')===stable);assert.equal(stable.dataset.stale,'false');
  await notebook.run(0);assert.deepEqual(notebook.result.evaluation.evaluated_roots,['out_area']);assert.deepEqual(notebook.result.plan.reused,['out_other']);
  report('selective checks/runs leave an independent output current and preserve its DOM');
  const typeView=editorFor(inputs()[0]).view;
  activateHover(typeView,1,1);await until(()=>document.querySelector('.roc-type-tooltip'));
  assert.match(document.querySelector('.roc-type-tooltip').textContent,/width : Dec/);typeView.dispatch({effects:closeHoverTooltips});
  report('hover displays the compiler’s checked type at the binding source location');
  inputs()[0].focus();editorFor(inputs()[0]).view.dispatch({selection:{anchor:1}});key('F2');await until(()=>$('rename-dialog').open);
  $('rename-name').value='length';$('rename-apply').click();await until(()=>!$('rename-dialog').open);
  assert.equal(source(inputs()[0]),'length = 4\nout_area = length * 5');await notebook.run();
  report('F2 opens atomic notebook rename and updates the definition and resolved reference');
  const ed=editorFor(inputs()[0]);ed.view.dispatch({changes:{from:ed.view.state.doc.length,to:ed.view.state.doc.length,insert:'\nlen'},selection:{anchor:ed.view.state.doc.length+4},userEvent:'input'});
  key(' ',{ctrlKey:true,code:'Space'});await until(()=>document.querySelector('.roc-completions'));
  assert.match(document.querySelector('.roc-completions').textContent,/length.*Dec/);key('Enter');assert(source(inputs()[0]).endsWith('\nlength'));
  const savedCompletions = ed.completions;
  ed.completions = () => ['length_m','length_cm','length_mm'].map(label => ({label,detail:'Dec'}));
  key(' ',{ctrlKey:true,code:'Space'});
  const activeOption = () => document.querySelector('.roc-completions [aria-selected="true"]')?.textContent;
  key('ArrowUp');assert.match(activeOption(),/^length_mm/);
  key('ArrowDown');assert.match(activeOption(),/^length_mDec/);
  key('ArrowDown');assert.match(activeOption(),/^length_cm/);
  key('Escape');assert(!document.querySelector('.roc-completions'));
  assert(document.activeElement===ed.element);
  assert(source(inputs()[0]).endsWith('\nlength'));
  ed.completions = savedCompletions;
  report('Ctrl-Space offers checked notebook names with types; Enter accepts completion and Escape dismisses it');
  notebook.undo();notebook.undo();await notebook.run();
  cellAction(0,'Dependencies & timing');assert($('dependencies-dialog').open);assert.match($('dependencies-content').textContent,/length|width/);$('dependencies-dialog').close();
  report('dependency explanations and execution counts are available from the cell menu');
  // Exercise the visible project dialog, including worker invalidation when an
  // imported file changes or is removed from this notebook.
  notebook.setAuto(false);
  fixture(notebook,s=>{s.cells=[makeCell('code','import Geometry\nout_project = Geometry.value')];});
  const openProject=()=>{$('document-menu').querySelector('summary').click();$('project-files').click();assert($('project-dialog').open);};
  const closeProject=()=>{$('project-dialog').querySelector('[data-close]').click();assert(!$('project-dialog').open);};
  openProject();$('project-path').value='Geometry.roc';$('project-source').value='Geometry := [].{ value : U64\nvalue = 7 }';$('project-save').click();
  await until(()=>notebook.state.files?.[0]?.path==='Geometry.roc');
  assert.equal($('project-select').value,'Geometry.roc');closeProject();
  $('run').click();await until(()=>notebook.result?.evaluation?.values?.[0]?.text==='7');
  const projectOutput=cards()[0].querySelector('.value');assert(projectOutput);
  openProject();assert.equal($('project-path').value,'Geometry.roc');
  $('project-source').value='Geometry := [].{ value : U64\nvalue = 8 }';$('project-save').click();closeProject();
  assert.equal(notebook.result,null);assert.equal(projectOutput.querySelector('pre').textContent,'7');
  $('run').click();await until(()=>notebook.result?.evaluation?.values?.[0]?.text==='8');
  assert(cards()[0].querySelector('.value')===projectOutput);
  await notebook.persist();assert.equal((await store.get(notebook.state.id)).files[0].source,notebook.state.files[0].source);
  openProject();$('project-remove').click();assert.equal(notebook.state.files.length,0);assert($('project-remove').disabled);closeProject();
  $('run').click();await until(()=>notebook.result!==null);
  assert(['diagnostic','runtime_error'].includes(notebook.result.status));assert.equal(notebook.result.evaluation.values.length,0);
  assert(notebook.result.evaluation.diagnostics.some(d=>d.message.includes('Geometry.roc')));assert.match($('document-diagnostics').textContent,/Geometry\.roc/);
  report('Project files dialog adds and edits imported modules, persists their sources, updates the existing output and invalidates removed imports');

  // Notebook menu choices use one level of controls, retaining the same model
  // conversions, persistence and undo as the former nested selectors.
  assert.equal(document.querySelectorAll('.header-menus select').length,0);
  assert.equal(document.querySelectorAll('footer #help,footer button').length,0);
  $('help-menu').open=true;$('shortcuts').focus();$('shortcuts').click();
  assert($('shortcuts-dialog').open);assert(!$('help-menu').open);
  $('shortcuts-dialog').querySelector('[data-close]').click();
  assert(document.activeElement===$('help-menu').querySelector('summary'));
  report('navbar controls contain no nested selectors; keyboard help lives in Help and restores focus when closed');

  window.scrollTo(0,0);
  for(const id of ['document-menu','edit-menu','view-menu','help-menu']) {
    const popup=$(id);popup.open=true;
    const panel=popup.querySelector('.menu-panel'),rect=panel.getBoundingClientRect();
    assert(rect.top>=0 && rect.bottom<=innerHeight+1,`${id} overflowed the viewport vertically`);
    const rows=[...panel.children].filter(node=>node.matches('button,a,.file-label') && !node.hidden);
    for(const row of rows) {
      const bounds=row.getBoundingClientRect();
      assert(bounds.left-rect.left>=4 && rect.right-bounds.right>=4,'Hover background reaches the menu border');
    }
    for(let i=1;i<rows.length;i++)assert(rows[i].getBoundingClientRect().top-rows[i-1].getBoundingClientRect().bottom>=1,'Adjacent menu hover backgrounds have no separation');
    popup.open=false;
  }
  report('menu hover rows have an inset and separation, and panels fit vertically in this viewport');

  const formatChoice=value=>document.querySelector(`[data-format="${value}"]`);
  await notebook.format('roc');fixture(notebook,s=>{s.cells=[makeCell('code','out_format = 42')];});
  assert.equal(formatChoice('roc').getAttribute('aria-pressed'),'true');
  formatChoice('markdown').click();assert(formatChoice('roc').disabled && formatChoice('markdown').disabled);
  await until(()=>notebook.state.format==='markdown' && !formatChoice('markdown').disabled);
  assert.equal(formatChoice('markdown').getAttribute('aria-pressed'),'true');assert.equal(formatChoice('roc').getAttribute('aria-pressed'),'false');
  await notebook.persist();assert.equal((await store.get(notebook.state.id)).format,'markdown');
  $('undo').click();assert.equal(notebook.state.format,'roc');
  await until(()=>formatChoice('roc').getAttribute('aria-pressed')==='true');
  fixture(notebook,s=>{s.cells=[makeCell('code','out_bad = {')];});
  const malformed=notebook.state.cells[0].source;
  formatChoice('markdown').click();await until(()=>notebook.status.startsWith('Fix diagnostics before switching format') && !formatChoice('markdown').disabled);
  assert.equal(notebook.state.format,'roc');assert.equal(notebook.state.cells[0].source,malformed);assert.equal(formatChoice('roc').getAttribute('aria-pressed'),'true');
  notebook.undo();
  report('flat format choices persist successful conversions, follow Undo and retain the original format and source after diagnostics');

  const themeChoice=value=>document.querySelector(`button[data-theme="${value}"]`),themeBefore=localStorage.getItem('roclet.theme');
  themeChoice('dark').click();assert.equal(document.documentElement.dataset.theme,'dark');
  await until(()=>themeChoice('dark').getAttribute('aria-pressed')==='true');
  assert.equal(localStorage.getItem('roclet.theme'),'dark');
  localStorage.setItem('roclet.theme','light');dispatchEvent(new StorageEvent('storage',{key:'roclet.theme',newValue:'light',storageArea:localStorage}));
  assert.equal(document.documentElement.dataset.theme,'light');
  await until(()=>themeChoice('light').getAttribute('aria-pressed')==='true');
  assert.equal(themeChoice('dark').getAttribute('aria-pressed'),'false');
  themeChoice('system').click();await until(()=>themeChoice('system').getAttribute('aria-pressed')==='true');
  assert.equal(document.documentElement.dataset.theme,matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
  themeChoice(['light','dark'].includes(themeBefore)?themeBefore:'system').click();if(themeBefore===null)localStorage.removeItem('roclet.theme');
  report('flat theme choices reflect persisted preferences, other-tab changes and the system theme');

  const other=makeCell('code','out_recent = 84'),alternate={...notebook.state,id:crypto.randomUUID(),title:'Another QA notebook',cells:[other],files:[],source:'',sourceCurrent:false,revision:1,autoRun:false};
  delete alternate._storageVersion;await store.save(alternate);await notebook.persist();
  const currentId=notebook.state.id,openRecent=()=>{$('document-menu').open=true;$('recent').focus();$('recent').click();};
  openRecent();await until(()=>$('recent-list').querySelector(`[data-notebook-id="${alternate.id}"]`));
  assert($('recent-dialog').open);assert.equal($('recent-list').querySelector(`[data-notebook-id="${currentId}"]`).getAttribute('aria-current'),'true');
  $('recent-dialog').querySelector('[data-close]').click();assert(!$('recent-dialog').open);assert(document.activeElement===$('document-menu').querySelector('summary'));
  openRecent();await until(()=>$('recent-list').querySelector(`[data-notebook-id="${alternate.id}"]`));
  const get=store.get.bind(store);store.get=async()=>undefined;
  try {
    $('recent-list').querySelector(`[data-notebook-id="${alternate.id}"]`).click();
    await until(()=>$('recent-status').textContent.includes('no longer available') && !$('recent-list').inert);
    assert($('recent-dialog').open);assert.equal(notebook.state.id,currentId);
  } finally {store.get=get;}
  $('recent-list').querySelector(`[data-notebook-id="${alternate.id}"]`).click();
  // The draft id changes before the asynchronous reveal and focus complete.
  await until(()=>notebook.state.id===alternate.id && !$('recent-dialog').open && !$('recent-list').inert);
  assert.equal($('title').value,alternate.title);assert.equal(document.title,`Roclet: ${alternate.title}`);
  assert($('notebook').contains(document.activeElement),'Opening a recent notebook should return focus to its content');
  openRecent();await until(()=>$('recent-list').querySelector(`[data-notebook-id="${alternate.id}"]`));
  $('recent-list').querySelector(`[data-notebook-id="${alternate.id}"]`).parentElement.querySelector('.remove-recent').click();
  await until(()=>!$('recent-list').querySelector(`[data-notebook-id="${alternate.id}"]`));
  assert($('recent-dialog').open);assert.equal(notebook.state.id,alternate.id);
  assert.equal((await store.get(alternate.id)).title,alternate.title);
  await notebook.persist();assert(!(await store.list()).some(record=>record.id===alternate.id));
  $('recent-dialog').querySelector('[data-close]').click();
  report('Removing an open notebook from recents preserves its draft and stays removed after autosave');
  const list=store.list.bind(store);store.list=async()=>[];
  try {
    openRecent();await until(()=>$('recent-list').children.length===0 && $('recent-status').textContent.length>0 && !/loading/i.test($('recent-status').textContent));
    assert($('recent-dialog').open);assert.equal($('recent-list').querySelectorAll('button').length,0);
    $('recent-dialog').querySelector('[data-close]').click();
    store.list=async()=>{throw new Error('Storage unavailable');};
    openRecent();await until(()=>$('recent-status').textContent.includes('unavailable'));
    assert($('recent-dialog').open);assert.equal($('recent-list').querySelectorAll('button').length,0);
    $('recent-dialog').querySelector('[data-close]').click();
  } finally {store.list=list;}
  report('Recent notebooks marks the current draft, restores focus, switches content and explains empty, missing and unavailable drafts');

  // Keep the browser presentation real while holding the save/worker boundary.
  // This makes every toolbar phase observable without relying on a slow machine.
  fixture(notebook,s=>{s.cells=[makeCell('code','out_toolbar = 42')];});
  const toolbarResult=await notebook.run();await notebook.persist();
  const originalSession=notebook.session,originalSave=store.save.bind(store),originalTimeout=notebook.timeout;
  let pending,releaseSave;
  const saveGate=new Promise(resolve=>{releaseSave=resolve;});
  notebook.session={
    invalidate(){},stop(){pending?.reject(new DOMException('Stopped','AbortError'));},
    request(request,callbacks){
      let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
      pending={request,callbacks,resolve,reject};return promise;
    },
  };
  const bounds=node=>{const r=node.getBoundingClientRect();return [r.left,r.top,r.width,r.height];};
  const sameBounds=(actual,expected)=>actual.forEach((value,index)=>assert(Math.abs(value-expected[index])<.5,`Toolbar moved: ${actual} instead of ${expected}`));
  try {
    store.save=async record=>{await saveGate;return originalSave(record);};
    window.scrollTo(0,0);await measure();
    const runBounds=bounds($('run')),titleBounds=bounds($('title')),autoBounds=bounds($('auto').closest('label'));
    $('run').focus();$('run').click();
    assert(notebook.busy);assert($('run').hidden);assert(!$('stop').hidden);assert(document.activeElement===$('stop'));
    sameBounds(bounds($('stop')),runBounds);sameBounds(bounds($('title')),titleBounds);sameBounds(bounds($('auto').closest('label')),autoBounds);
    assert.match(notebook.status,/Saving before/);
    releaseSave();await until(()=>pending);
    pending.callbacks.onPackageWaiting(true);assert.match(notebook.status,/Waiting for package/);assert(!$('stop').hidden);assert($('run').hidden);
    sameBounds(bounds($('stop')),runBounds);sameBounds(bounds($('title')),titleBounds);
    pending.callbacks.onPackageWaiting(false);sameBounds(bounds($('stop')),runBounds);
    $('stop').click();assert(!notebook.busy);assert(!$('run').hidden);assert($('stop').hidden);assert(document.activeElement===$('run'));
    sameBounds(bounds($('run')),runBounds);await notebook.persist();
    report('Run and Stop share stable bounds during saving, execution, package waiting and cancellation, transferring focus between the same toolbar slot');

    pending=null;$('run').focus();$('run').click();await until(()=>pending);
    pending.resolve(structuredClone(toolbarResult));await until(()=>!notebook.busy);
    assert(!$('run').hidden);assert($('stop').hidden);assert(document.activeElement===$('run'));sameBounds(bounds($('run')),runBounds);
    pending=null;inputs()[0].focus();const focusedEditor=document.activeElement;$('run').click();await until(()=>pending);
    assert(document.activeElement===focusedEditor);
    pending.reject(new Error('Toolbar test compiler failure'));await until(()=>!notebook.busy && notebook.status.startsWith('Run failed:'));
    assert(document.activeElement===focusedEditor);assert(!$('run').hidden);sameBounds(bounds($('run')),runBounds);
    pending=null;notebook.timeout=30;$('run').focus();$('run').click();await until(()=>pending);await until(()=>!notebook.busy);
    assert.match(notebook.status,/Stopped after/);assert(document.activeElement===$('run'));sameBounds(bounds($('run')),runBounds);
    report('completion, compiler errors and timeouts restore Run without moving the toolbar or stealing editor focus');
  } finally {
    releaseSave();pending?.reject(new DOMException('Test finished','AbortError'));
    notebook.session=originalSession;store.save=originalSave;notebook.timeout=originalTimeout;notebook.cancelPending();
  }

  // Exercise File commands with file handles; the native picker itself is owned by Chrome.
  const oldOpen=window.showOpenFilePicker,oldSave=window.showSaveFilePicker;
  const fileHandle=(name,source)=>({name,source,writes:0,
    async getFile(){return new File([this.source],this.name);},
    async isSameEntry(other){return this===other;},
    async queryPermission(){return 'granted';},
    async createWritable(){let pending;this.writes++;return {write:async text=>{pending=text;},close:async()=>{this.source=pending;},abort:async()=>{}};},
  });
  const local=fileHandle('local.roc','# %%\nanswer = 3\nout_answer = answer'),copy=fileHandle('copy.roc','');
  let picks=0;
  window.showOpenFilePicker=async()=>[local];window.showSaveFilePicker=async()=>{picks++;return copy;};
  try {
    $('open-local').click();await until(()=>$('save-status').textContent.includes('Saved to local.roc'));
    notebook.setAuto(false);notebook.editCell(0,'answer = 4\nout_answer = answer');
    assert.match($('save-status').textContent,/Unsaved changes to local.roc/);
    inputs()[0].focus();key('s',{metaKey:true});await until(()=>local.source.includes('answer = 4'));
    assert.match(local.source,/main! =/);assert.equal(picks,0);
    await until(()=>$('save-status').textContent.includes('Saved to local.roc'));
    local.source='# external edit';$('save').click();await until(()=>$('notice').textContent.includes('changed outside Roclet'));
    assert.equal(local.source,'# external edit');
    inputs()[0].focus();key('s',{metaKey:true,shiftKey:true});await until(()=>copy.source.includes('answer = 4'));
    assert.equal(picks,1);await until(()=>$('save-status').textContent.includes('Saved to copy.roc'));
    const before=notebook.state.id;let cancelled=false;
    window.showOpenFilePicker=async()=>{cancelled=true;throw new DOMException('Cancelled','AbortError');};
    $('open-local').click();await until(()=>cancelled);await measure();assert.equal(notebook.state.id,before);
    report('Open file and Save edit the original, external changes block overwrite, Save as reconnects and cancellation keeps the draft');
  } finally {window.showOpenFilePicker=oldOpen;window.showSaveFilePicker=oldSave;}

  // Count synchronous view work separately from the one eventual v1 save.
  // The limit cases use synthetic ASCII sources, one byte per UTF-16 unit.
  notebook.setAuto(false);
  for (const [count,untouched] of [[2,256*1024],[500,12]]) {
    fixture(notebook,s=>{s.cells=[makeCell(),...Array.from({length:count-1},()=>makeCell('code','x'.repeat(untouched)))];});
    await notebook.saveChain;
    const view=editorFor(inputs()[0]).view, others=cards().slice(1);
    const changes=new MutationObserver(()=>{});
    for (const card of others) changes.observe(card,{subtree:true,childList:true,attributes:true,characterData:true});
    const original=Text.prototype.toString;
    let units=0;
    Text.prototype.toString=function(){units+=this.length;return original.call(this);};
    try {
      for(let i=0;i<64;i++) view.dispatch({changes:{from:i,insert:'a'}});
      assert(units<=64*3,'The panel repeatedly extracted editor text: '+units);
      assert.equal(changes.takeRecords().length,0,'The panel rewrote unrelated cells');
    } finally {changes.disconnect();Text.prototype.toString=original;}
    await notebook.flushEdits();
    assert.equal((await store.get(notebook.state.id)).cells[0].source,'a'.repeat(64));
    report(`Panel with ${count} cells, ${untouched} untouched bytes per neighbor, 64 inserted bytes, ${units} synchronous units read and no unrelated DOM writes`);
  }

  await notebook.persist(); bench.dispose(); store.close();
  await new Promise((resolve,reject)=>{const request=indexedDB.deleteDatabase(name); request.onsuccess=resolve;request.onerror=()=>reject(request.error);});
  parent.postMessage({rocletUiTest:true,status:`PASS — ${count} Roclet UI contracts`,log,result:'pass'},new URL(document.baseURI).origin);
} catch(error) { parent.postMessage({rocletUiTest:true,status:'FAIL',log:log+(error.stack??error.message),result:'fail'},new URL(document.baseURI).origin); }
finally { bench?.dispose(); store.close(); }
function fixture(notebook, prepare) {
  const draft=structuredClone(notebook.state);
  prepare(draft);
  notebook.replaceCells(draft.cells,draft.preamble);
}
