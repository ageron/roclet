// The controller owns notebook and browser capabilities. Only publish fields
// observed by the menus, so ordinary keystrokes don't cross the port boundary.
export const toolbarActions = Object.create(null);
let snapshot, send;

function update(next) {
  if (snapshot && Object.keys(next).every(key => next[key] === snapshot[key])) return;
  snapshot = next;
  send?.(snapshot);
}

export function publishToolbar(panel, { two, engineDetails, serverProject, changingFormat }) {
  const notebook = panel.notebook;
  update({
    title: panel.title ?? '',
    two,
    engine_details: !!engineDetails,
    format: notebook?.state?.format ?? 'roc',
    changing_format: !!changingFormat,
    mode: notebook?.state?.mode ?? 'notebook',
    theme: document.documentElement.dataset.themePreference ?? 'system',
    save_status: notebook?.saveStatus ?? '',
    can_undo: !!notebook?.history.length,
    can_redo: !!notebook?.future.length,
    can_open: !!(serverProject || window.showOpenFilePicker),
    can_save_as: !!(serverProject || window.showSaveFilePicker),
  });
}

export default {
  'roclet/toolbar/state': {
    subscribe: (_, { emit }) => {
      send = emit;
      if (snapshot) emit(snapshot);
      const themeChanged = ({ detail }) => {
        if (snapshot) update({ ...snapshot, theme: detail });
      };
      window.addEventListener('roclet-theme', themeChanged);
      return () => {
        window.removeEventListener('roclet-theme', themeChanged);
        if (send === emit) send = undefined;
      };
    },
  },
  'roclet/toolbar/action': {
    // File pickers and clipboard actions need the original user activation.
    command: ({ id, value }) => { toolbarActions[id](value); },
  },
};
