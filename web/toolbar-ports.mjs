// One coherent observation for the tabs and toolbar. No source, attachments
// or history contents cross this port. User commands stay synchronous for
// clipboard and picker activation.
export const toolbarActions = Object.create(null);
let previous, send;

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
  update({
    left:panelFacts(bench.left), right:panelFacts(bench.right),
    active:bench.slotOf(bench.active), count:bench.panels.length, narrow:!!bench.narrow?.matches,
    engine_details:!!engineDetails, changing_format:!!changingFormat,
    theme:document.documentElement.dataset.themePreference ?? 'system',
    can_open:!!(serverProject || window.showOpenFilePicker),
    can_save_as:!!(serverProject || window.showSaveFilePicker),
  });
}
export default {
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
        if (send===emit) { send=undefined; previous=undefined; }
      };
    },
  },
  'roclet/studio/command': {
    command: ({id,value,slot,notebook}) => {
      // A delayed DOM event for a replaced tab must never edit its new owner.
      if (slot!==previous?.active || notebook!==previous[slot].notebook) return;
      toolbarActions[id](value);
    },
  },
};
