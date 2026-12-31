// One coherent observation for the tabs and toolbar. No source, attachments
// or history contents cross this boundary. User commands stay synchronous for
// clipboard and picker activation.
export const toolbarActions = Object.create(null);
let previous, send, binding = 0;
let workspace, left, right;
const generation = panel => panel?.notebook.captureGuard()?.generation;
function samePanel(panel, prior) {
  return panel === prior.panel && generation(panel) === prior.generation;
}
function sameBinding(bench) {
  return previous && bench.active === bench[previous.active]
    && !!bench.narrow?.matches === previous.narrow
    && samePanel(bench.left,left) && samePanel(bench.right,right);
}

function panelFacts(panel) {
  const notebook = panel?.notebook, state = notebook?.state;
  return {
    notebook:state?.id ?? '', title:panel?.title ?? '',
    busy:!!notebook?.busy, status:notebook?.status ?? '', save_status:notebook?.saveStatus ?? '',
    format:state?.format ?? 'roc', mode:state?.mode ?? 'notebook',
    can_undo:!!notebook?.canUndo, can_redo:!!notebook?.canRedo,
  };
}
const equal = (a,b) => Object.keys(a).every(key=>a[key]===b[key]);
function update(next) {
  if (previous && equal(next.left,previous.left) && equal(next.right,previous.right)
      && equal({...next,left:null,right:null},{...previous,left:null,right:null})) return;
  previous = next;
  send?.(next);
}
export function publishToolbar(bench, {engineDetails, serverProject, changingFormat}) {
  // Reopening the same draft and switching away then back both revoke
  // in-flight commands. Tab and close commands also name the other slot.
  workspace = bench;
  const active = bench.slotOf(bench.active);
  const narrow = !!bench.narrow?.matches;
  if (!sameBinding(bench)) {
    binding++;
    left = {panel:bench.left, generation:generation(bench.left)};
    right = {panel:bench.right, generation:generation(bench.right)};
  }
  update({
    binding:String(binding),
    left:panelFacts(bench.left), right:panelFacts(bench.right),
    active, count:bench.panels.length, narrow,
    engine_details:!!engineDetails, changing_format:!!changingFormat,
    theme:document.documentElement.dataset.themePreference ?? 'system',
    can_open:!!(serverProject || window.showOpenFilePicker),
    can_save_as:!!(serverProject || window.showSaveFilePicker),
  });
}

function writePanel(w, p) {
  return w.str(p.notebook).str(p.title).str(p.status).str(p.save_status)
    .bool(p.busy).str(p.format).str(p.mode).bool(p.can_undo).bool(p.can_redo);
}

function encodeWorkspace(ws, WireWriter) {
  const w = new WireWriter().str(ws.binding);
  writePanel(w, ws.left);
  writePanel(w, ws.right);
  return w.str(ws.active).u32(ws.count).bool(ws.narrow)
    .bool(ws.engine_details).bool(ws.changing_format).str(ws.theme)
    .bool(ws.can_open).bool(ws.can_save_as);
}

const ports = {
  'roclet/studio/workspace': {
    subscribe: (_, {emit}) => {
      send=emit;
      if (previous) emit(previous);
      const themeChanged = ({detail}) => {
        if (previous) update({...previous,theme:detail});
      };
      window.addEventListener('roclet-theme',themeChanged);
      return () => {
        window.removeEventListener('roclet-theme',themeChanged);
        if (send===emit) { send=undefined; previous=workspace=left=right=undefined; }
      };
    },
  },
  'roclet/studio/command': {
    command: ({id,value,slot,notebook,binding}) => {
      // A delayed DOM event for a replaced tab must never edit its new owner.
      if (!send || !previous || binding!==previous.binding || slot!==previous.active || notebook!==previous[slot].notebook) return;
      // The Joy observation can lag a tab switch, startup or disposal.
      // Only the live writer may launch work (including native pickers).
      if (!workspace || workspace.holdScheduling || workspace.disposed || !sameBinding(workspace)) return;
      if (workspace.active.notebook.pendingInput && id !== 'activate') return;
      toolbarActions[id](value);
    },
  },
};

export async function mountStudio({ root, wasmUrl }) {
  const { defineEffect, defineSubscription, mount, WireWriter } = await import('../joy-runtime.mjs');
  defineSubscription('roclet/studio/workspace', (_args, _host, emit) =>
    ports['roclet/studio/workspace'].subscribe({}, { emit: state => emit(encodeWorkspace(state, WireWriter)) }));
  defineEffect('roclet/studio/command', args => {
    const id = args.str();
    const value = args.str();
    const slot = args.str();
    const notebook = args.str();
    const bindingId = args.str();
    ports['roclet/studio/command'].command({ id, value, slot, notebook, binding: bindingId });
  });
  return mount({ wasm: wasmUrl, root, flags: '' });
}

export default ports;
