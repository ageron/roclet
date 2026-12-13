# Where to change Roclet

The four Signals pages have small entry points in `site/`. Start with the
model for the page and follow its ports to the browser.

| Page | Entry point | Model | Browser entry |
| --- | --- | --- | --- |
| Home | `main.roc` | `Home.roc` | `web/home-ports.mjs` |
| Installation | `guide.roc` | `Install.roc` | `web/guide.mjs` |
| Formats | `playground.roc` | `Formats.roc` | `web/formats.mjs` |
| Notebooks | `studio-main.roc` | `Studio.roc`, `Toolbar.roc` | `web/edit.mjs`, `web/toolbar-ports.mjs` |

## Follow an edit

1. [CodeMirror](../../web/cell-editor.mjs) captures the transaction base,
   selections and edits. [The document port](../../web/document-port.mjs)
   retains persistent text trees, line endings and undo handles.
2. [The notebook host](../../web/edit-model.mjs) calls
   [the synchronous Roc entry point](../../site/notebook.roc) via
   [the Wasm bridge](../../web/roc.mjs). [Document](../../site/Document.roc)
   validates the write, selects fields and orders history handles.
   [Draft](../../site/Draft.roc) decides which revisions can be saved,
   executed or published. New decisions about stale results belong here.
3. [DraftStore](../../web/edit-store.mjs) applies the v1 transaction in
   IndexedDB. A save receipt can advance the storage version after another
   edit. Commands that only depend on content use `isRevision`. A command
   tied to an exact save also checks its storage version with `isCurrent`.
4. [NotebookPanel](../../web/notebook-panel.mjs) updates the views.
   [Search](../../site/Search.roc) plans literal matches, navigation and
   replacement sizes. [The search controls](../../web/notebook-search.mjs)
   bind offsets to a revision and surface. The disposable
   [worker](../../web/notebook-search-worker.mjs) runs ECMAScript regexes.
5. [Workbench](../../web/workbench.mjs) owns the panels. Opening the editor
   returns one workspace, even for concurrent calls to `startNotebook()`.
   Use `bench.active.notebook` for the active model. Dispose the workspace
   to release the shared highlighter and Signals mount.

## Follow a compiler request

[Session](../../site/Session.roc) governs admission, queuing, deadlines and
receipt validity. [DocumentSession](../../web/document-session.mjs) drives
a request and its package continuations. [The compiler service](../../web/compiler-service.mjs)
owns worker slots. [The wire module](../../web/compiler-wire.mjs) checks
message fields at the worker boundary.

[The worker](../../web/format-worker.mjs) applies
[workspace changes](../../web/workspace.mjs) to the
[Wasm transport](../../compiler-adapter/wasm.mjs). Compiler and interpreter
work lives in [compiler-adapter](../../compiler-adapter/README.md). A failed
partial mount discards the worker. A retry rebuilds from the desired files.

## Add a check or a browser module

- Put Roc properties and growth checks in [tests/home](../../tests/home).
  This suite covers all four pages. Register new workloads in its
  `main.roc` and check the inventory in [home-oracles.py](../../tools/home-oracles.py).
- Use `tests/*.test.mjs` for Node tests and [tests/browser](../../tests/browser)
  for browser scenarios. The HTML launchers stay under `web/` so existing
  test links, relative fetches and service worker scope keep working.
  [editor-frame.mjs](../../tests/browser/editor-frame.mjs) runs a scenario
  with the production editor DOM and import map.
- Register browser suites in [test-browser.mjs](../../tools/test-browser.mjs)
  and cross-engine cases in [test-browser-engines.mjs](../../tools/test-browser-engines.mjs).
  Preserve [the old draft writer](../../tests/draft-store-v1.mjs) as the
  independent compatibility fixture.
- List shipped browser modules in [package.zig](../../tools/package.zig).
  The offline manifest is generated from that list. Keep test modules and
  their launchers out of the release archives.

See the [build and verification commands](../installation.md#build-from-source).
