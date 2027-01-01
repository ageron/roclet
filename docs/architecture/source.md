# Where to change Roclet

The four Signals pages have small entry points in `site/`. Start with the
model for the page and follow its ports to the browser.

| Page | Entry point | Model | Browser entry |
| --- | --- | --- | --- |
| Home | `main.roc` | `Home.roc` | `web/ports/home-ports.mjs` |
| Installation | `guide.roc` | `Install.roc` | `web/guide.mjs` |
| Formats | `playground.roc` | `Formats.roc` | `web/formats.mjs` |
| Notebooks | `studio-main.roc` | `Studio.roc`, `Toolbar.roc` | `web/edit.mjs`, `web/ports/toolbar-ports.mjs` |

## Where each browser module belongs

Keep page entry points in `web/` and import supporting modules directly from
their folders. The Roc modules share the `site/` directory because the pinned
compiler reads `import Notebook.Draft` as a type import from `Notebook.roc`.

| Folder | Browser responsibilities | Related Roc modules in `site/` |
| --- | --- | --- |
| [editor](../../web/editor) | CodeMirror, cursor movement and highlighting | Editor, Source |
| [notebook](../../web/notebook) | Cells, panels, search, snippets and workspace UI | Cells, Draft, Panel, Search, Snippets, Workbench |
| [compiler](../../web/compiler) | Worker sessions, compiler messages, virtual files and build cache | Session |
| [packages](../../web/packages) | Package downloads, local mirrors, prompts and progress | Session |
| [files](../../web/files) | Local projects, attachments, imports, exports and Gists | Files, Attachments, Routes |
| [storage](../../web/storage) | Draft persistence, offline installation and recovery | Draft |
| [rendering](../../web/rendering) | Markdown, math, charts and interactive outputs | Inputs |
| [ports](../../web/ports) | Joy effects/subscriptions, document handles and calls into editor Wasm | Home, Toolbar, Document, notebook |
| [shared](../../web/shared) | Stable ordering used across features | |

`zig build site` generates `web/joy-runtime.mjs` (the minified Joy runtime plus
clipboard and DOM features) and `zig build package` generates `web/offline-worker.mjs`.
The worker stays at the root of `web/` so its scope still covers every page
under that directory. Its implementation lives in [storage](../../web/storage/offline-runtime.mjs).

## Follow an edit

1. [CodeMirror](../../web/editor/cell-editor.mjs) captures the transaction base,
   selections and edits. [The document port](../../web/ports/document-port.mjs)
   retains persistent text trees, line endings and undo handles.
2. [The notebook host](../../web/notebook/edit-model.mjs) calls
   [the synchronous Roc entry point](../../site/notebook.roc) via
   [the Wasm bridge](../../web/ports/roc.mjs). [Document](../../site/Document.roc)
   validates the write, selects fields and orders history handles.
   [Draft](../../site/Draft.roc) decides which revisions can be saved,
   executed or published. New decisions about stale results belong here.
3. [DraftStore](../../web/storage/edit-store.mjs) applies the v1 transaction in
   IndexedDB. A save receipt can advance the storage version after another
   edit. Commands that only depend on content use `isRevision`. A command
   tied to an exact save also checks its storage version with `isCurrent`.
4. [NotebookPanel](../../web/notebook/notebook-panel.mjs) updates the views.
   [Search](../../site/Search.roc) plans literal matches, navigation and
   replacement sizes. [The search controls](../../web/notebook/notebook-search.mjs)
   bind offsets to a revision and surface. The disposable
   [worker](../../web/notebook/notebook-search-worker.mjs) runs ECMAScript regexes.
5. [Workbench](../../web/notebook/workbench.mjs) owns the panels. Opening the editor
   returns one workspace, even for concurrent calls to `startNotebook()`.
   Use `bench.active.notebook` for the active model. Dispose the workspace
   to release the shared highlighter and Signals mount.

## Follow a compiler request

[Session](../../site/Session.roc) governs admission, queuing, deadlines and
receipt validity. [DocumentSession](../../web/compiler/document-session.mjs) drives
a request and its package continuations. [The compiler service](../../web/compiler/compiler-service.mjs)
owns worker slots. [The wire module](../../web/compiler/compiler-wire.mjs) checks
message fields at the worker boundary.

[The worker](../../web/compiler/format-worker.mjs) applies
[workspace changes](../../web/compiler/workspace.mjs) to the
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
