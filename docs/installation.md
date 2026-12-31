# Getting started with Roclet

Roclet is an experimental alpha. Chrome is the primary test browser.

## Use a hosted copy

Open **[ageron.github.io/roclet](https://ageron.github.io/roclet/)** in Chrome. Nothing needs to be
installed: the compiler and editor run in your browser. The first visit downloads
the compiler, so give it a moment to load.

Choose a demo from the home page, or select **New notebook** to start an empty
notebook. Recent notebooks reopen your saved drafts. In the editor, use
**File → Rich Outputs and Widgets example** to try a first calculation, or **File → New notebook**
to start another. Change `width` and see its results update. Use the insertion buttons between
cells to add code or Markdown. Press Cmd+Enter on macOS or Ctrl+Enter elsewhere
to run a cell. Auto-run updates results after edits.

## Edit local files

In Chrome, choose **File → Open file** to edit a `.roc` or `.md` file directly.
**Save** (Cmd/Ctrl-S) writes back to that file after you grant write permission.
**Save as** (Shift-Cmd/Ctrl-S) chooses another file; new notebooks ask for a
location on their first save. Changing formats also asks for a new location.

Browser autosave still keeps a recovery draft. The status bar distinguishes
unsaved file changes from the browser draft's save status. If another editor
changes the file, Roclet refuses to overwrite it: reopen it or save your version
to another file. File connections last for the current page session; after a
reload, use **Open file** to reconnect. **Import a copy** and **Download a copy**
remain available, including in browsers without direct file access.

Roc files are saved as runnable apps, so resolve compilation errors before
saving them, or switch to Markdown to save unfinished work.

## Work with a local project

Build Roclet with `zig build`, then run:

```sh
./zig-out/bin/roclet serve                         # Current directory
./zig-out/bin/roclet serve ~/projects/my-project   # Another directory
./zig-out/bin/roclet serve ~/notes/example.roc     # Open a notebook
```

In a downloaded server distribution, use `./roclet` instead. Keep the
executable and web assets together. No Node.js or Python is needed.

The command opens your browser and listens on `127.0.0.1` by default. The home page
lists project notebooks; **File → Open file** selects another. **Save** writes
to the original file, and **Save as** chooses a relative path within the project.
New notebooks ask for a filename on their first save. Parent directories must
already exist. Starting with a file uses its parent directory as the project.

File associations survive reloads in local mode. Browser autosave remains a
recovery copy, including unsaved edits. Changes made by another editor are
checked when you return to Roclet; clean notebooks reload, while unsaved edits
are preserved and conflicting saves are refused. Files are replaced atomically.

Local modules and text imports are read from the notebook's directory and its
subdirectories before each compiler request. Edit those files with your usual
editor, then run the notebook again. Hidden files, symlinks, `node_modules`,
`zig-out`, and `zig-pkg` are excluded. The existing limit of 256 supporting text
files and 16 MiB applies; choose a focused project directory. The root
`Main.roc`/`main.roc` name remains reserved for the generated notebook module.

GitHub release packages download automatically through the local server and
are verified against their Roc hashes. With `HOME` set, they are cached in
`~/.cache/roclet/packages` for reuse across server restarts and offline sessions.
Compilation and execution still happen in browser WASM. The static website
continues to work independently without a server.

To allow access from another computer, use `--bind 0.0.0.0` (all IPv4 interfaces)
or bind a specific local IP address. For IPv6 use `--bind ::`. In the browser,
use the server's numeric IP and port, such as `http://192.168.1.10:4173/`.
Project access requires the private URL printed in the terminal, which includes
a fresh random token on each server start. The browser exchanges it for an HttpOnly
session cookie and removes the token from the address bar. Keep that URL private:
anyone with it can read and edit the project. After a restart, open the new URL.
HTTP does not encrypt the token or notebook traffic; use a trusted network or an
SSH tunnel when connecting remotely.
The default `127.0.0.1` keeps access on your computer.

`roclet serve-static /path/to/website --port 8080` serves website assets without
project file access. It also supports `--bind`; a bare `roclet demos` is no longer
a valid command. Run `roclet --help` for examples and options.

Use `--port 4174` to choose a different port or `--no-browser` to print the URL
without opening it. `--assets /path/to/roclet` selects a web distribution when
it is not next to the executable. Keep the same port to reuse browser recovery
storage. Stop the server with Ctrl-C.

## Attach data files

Choose **File → Attachments → Choose files…**, or drop files onto the attachment
dialog. Roclet copies each file into the notebook; it does not upload the data or
keep a live connection to the original file. Files initially use a path such as
`data/measurements.csv`. Select a file to preview it, download its original bytes,
or copy a Roc import:

```roc
import "data/measurements.csv" as csv_text : Str
```

`Str` imports require valid UTF-8. To read a binary file, or preserve any byte
sequence without text decoding, choose **Raw bytes · List(U8)**:

```roc
import "data/sample.bin" as sample_bytes : List(U8)
```

The attachment store preserves every byte, including line endings and byte-order
marks. CSV/JSON decoding is a separate Roc operation. The
[CSV demo](https://ageron.github.io/roclet/web/edit.html?example=csv-attachments)
uses roc-parser to decode column names and numeric types, handle quoted fields,
and report invalid data. Its first run may need the existing package-download
fallback; verified packages are cached for offline use.

**Replace file…** changes the saved copy while keeping its path, even when the
replacement has another filename. With Auto-run on, dependent calculations
update. **Remove** deletes the attachment and imports of it then report a missing
file. **Undo** restores replaced or removed files. **Update path** changes the
relative path; update the corresponding import in your code as well. Paths may
contain folders, spaces, and Unicode; absolute paths, `..`, duplicate paths,
and paths already used by project sources are rejected.

Undo history retains at most 64 MiB of distinct attachment contents, including
the current files; older undo entries are discarded when necessary. Reimporting
identical data shares its saved contents rather than retaining another copy.
Closing the attachment dialog cancels a pending disk read without changing the
notebook. The dialog can be reopened immediately, even if that read
has not finished.

Browser drafts retain attachments, including after reload. Each notebook supports
up to 128 attachments totaling 16 MiB. These are Roclet's current limits, not
general browser file-size limits. Previews show only the first 4 KiB of text or
256 binary bytes; truncation never changes the saved file.

Download a **Roclet bundle** to preserve the source and attachments together.
Bundles store original file bytes, relative paths, media types, and checked
content hashes. Import verifies them before opening an independent copy with
Auto-run off. Bundles are limited to 40 MiB, including project sources and any
selected result snapshots. Interactive sites also carry their notebook bundle.

A `.roc` or `.md` source save/download does **not** include attachment bytes.
To run source with ordinary Roc, provide the same files at the same relative
paths. Static reports show captured outputs; use a bundle for editable data.
Browser storage belongs to one origin/profile and can be cleared, so keep a
downloaded bundle for work you want to preserve.

## Work offline

1. While connected, choose **File → Offline & storage → Prepare for offline use**.
2. Wait for **Ready offline**, then bookmark the current address.
3. Close Roclet and reopen that same bookmark. You can now edit and run offline.

Use the same browser profile and address: a different port, domain, or profile
has separate drafts. Browser storage can be cleared or evicted, so keep downloaded
copies of important work. When an update is prepared, close all Roclet tabs and
reopen to activate it.

If an offline update fails before the editor confirms its first compiler
request, the service worker retains the last verified version. Download a
bundle for any changes first. If the editor paused after a conflicting
transaction, use **Download pending text** as well. Close **every** Roclet
tab, including any failed startup or rollback page. Open a fresh tab in
the same browser profile and visit `web/edit.html?controller=previous`
on the same origin and under the same deployment prefix. In WebKit,
retrying in an existing tab can keep the previous page registered as a
live client and block the switch. The worker checks the retained assets
and switches the entire editor before loading a draft. The v1 draft store
and attachment Blobs stay in place.

After a successful compiler-backed boot, the previous cache can be retired.
If there is no previous cache, restore the last verified deployment on the
same origin and update the offline installation. Avoid clearing site data.
An offline installation is separate from the browser's draft database.

## Install the latest server

On macOS or Linux:

```sh
curl -fsSL https://ageron.github.io/roclet/install.sh -o /tmp/roclet-install.sh
sh /tmp/roclet-install.sh
```

On Windows, in PowerShell:

```powershell
Invoke-WebRequest https://ageron.github.io/roclet/install.ps1 -OutFile "$env:TEMP/roclet-install.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP/roclet-install.ps1"
```

The scripts select the latest server release, detect your platform, and verify
SHA256SUMS before installing. You can inspect the script before running it.
No administrator access, Roc, or Zig installation is needed. On macOS/Linux,
follow the printed PATH instruction if needed; Windows updates your user PATH.
Then run `roclet serve` in your project directory and open the private token URL.
Press Ctrl+C to stop the server.

Run the installer again to upgrade. To select a specific version, pass `0.2.0`
to the shell script or `-Version 0.2.0` to the PowerShell script. Files live in
`~/.local/share/roclet/versions` (macOS/Linux) or `%LOCALAPPDATA%/Roclet/versions`
(Windows); older versions are retained. The launcher lives in `~/.local/bin`
or `%LOCALAPPDATA%/Roclet/bin`, respectively.

See the [installation page](https://ageron.github.io/roclet/web/install.html)
for manual downloads. Archives are named `roclet-VERSION-PLATFORM.tar.gz`
(or `.zip` on Windows); keep the extracted executable and web assets together.
The server distribution is separate from the source-built headless runner below.
New server releases are marked as GitHub's latest release for the installers.

## HTTPS with Caddy

Roclet supports HTTPS through a reverse proxy on the same computer:

```sh
roclet serve demos --public-url https://localhost:8443 --no-browser
```

In a second terminal, after installing [Caddy](https://caddyserver.com/docs/install):

```sh
caddy reverse-proxy --from localhost:8443 --to 127.0.0.1:4173
```

Open the HTTPS token URL printed by Roclet. Caddy may request administrator
permission to trust its local certificate. Keep both processes running.
`--public-url` accepts only an HTTPS origin, without a path, query, or fragment,
and requires Roclet to bind to `127.0.0.1` or `::1`. Caddy terminates TLS;
Roclet uses HTTP on loopback and secure cookies for browser authentication.
See the [installation page](https://ageron.github.io/roclet/web/install.html)
for public-domain and private-network setup, including certificate trust.

## Build from source

Install **Zig 0.17.1**, Git, and tar. Clone this Roclet repository, then obtain a
Roc compiler checkout:

```sh
git clone https://github.com/roc-lang/roc.git ../roc-compiler
sh tools/prepare-compiler.sh ../roc-compiler
zig build
zig build serve
```

Run these commands from the Roclet directory. The preparation command reads the exact Roc
commit from `compiler.lock.json` and prepares its own copy with the versioned
embedding API additions. The Zig build imports its exported compiler modules as
a path dependency; it doesn't modify your
compiler checkout. If the required commit is missing, run `git -C ../roc-compiler fetch origin`.
The first build needs network access for compiler dependencies, several GiB of
RAM, and time to compile. No separately installed Roc, Node.js, npm, or Python is required.

Open <http://127.0.0.1:4173/web/edit.html>. To choose another port:

```sh
zig build serve -- 4174
```

Run `zig build site` to compile all four Joy pages with the pinned compiler.
The homepage and guide are prerendered with `joy-html` and hydrated in the
browser. Both retain links and instructions while WebAssembly loads. The editor
and playground mount in the browser.

| URL | Joy entry point | Page module |
| --- | --- | --- |
| `/` | `site/main.roc` | `Home` |
| `/web/edit.html` | `site/studio-main.roc` | `Studio`, `Toolbar`, `Dialogs` |
| `/web/formats.html` | `site/playground.roc` | `Formats` |
| `/web/install.html` | `site/guide.roc` | `Install` |

The old `/web/studio.html` address forwards query parameters and fragments to
the editor. Change the installation template in `site/guide.html`. The build
generates `web/install.html` and points the three pages under `web/` at the
same fingerprinted runtime as the homepage in `site/dist/`.

For changes only to the synchronous editor logic, run `zig build editor` to
compile `site/notebook.roc` into `web/editor.wasm` before running Node tests or
reloading the editor. `zig build package` includes all four pages, their modules
and the notebook compiler in the Pages and offline distributions.

After the first build, `zig build` reuses Zig's build cache. Repeat the preparation
command when the compiler pin or embedding API patch changes. The default compiler
build mode is ReleaseFast. Browser compiler artifacts are cached separately in
IndexedDB and reused after worker restarts.

Display modules and their release URL are runtime assets, so updating them does
not rebuild either engine. `zig build adapter` regenerates `artifacts/display.json`
and its manifest using the cached engines. For a quick source-checkout preview,
`zig build display-assets` regenerates only that JSON file; run `zig build` before
packaging to refresh the manifest and offline assets as well.

To test and package a release:

```sh
zig build test
zig build package
zig build test-site
```

`zig build test` also runs `zig build check`: `zig fmt --check`, the tidy rules in
`ci/tidy.zig` (banned patterns, dead private declarations, Markdown titles), the
lints in `ci/zig_lints.zig`, and a dead-file scan over tracked Zig sources. Run
`zig build check` alone for a fast pre-commit pass.

For faster local iteration, `-Dllvm=false` builds the native and WASM adapters
with Zig's self-hosted backend, which takes seconds instead of minutes. Prepare
the compiler as above, then use `zig build test -Dllvm=false` or
`zig build serve -Dllvm=false`. These builds retain the default `ReleaseFast`
optimization mode, but the resulting adapters run several times slower. Release
artifacts, CI and performance measurements use the default LLVM backend.
The versioned embedding patch includes the WASM assembly metadata needed by
the self-hosted linker; no manual compiler edits are required.

The in-process compiler tests (`test-unit`, `test-engine`) embed the whole
compiler. An LLVM build of each needs about 13 GiB, so on x86_64 hosts they use
the self-hosted backend even in release builds; pass `-Dtest-llvm=true` to
build them with LLVM. Native/WASM parity always tests the shipped LLVM engines.

Browser checks run separately: open `/web/edit-ui-conformance.html`,
`/web/dual-conformance.html` (side-by-side notebooks; add `?medium` or
`?compact` for the 1000px and 390px layouts),
`/web/document-conformance.html`, `/web/m5-conformance.html`, and
`/web/math-conformance.html` on your local server. With Node.js 22+ and Chrome,
`node tools/test-browser.mjs` runs the core browser suites, including startup
and desktop and compact UI checks. Run `zig build package` before the local
server and Chrome tests so the generated homepage and offline assets exist.
`zig build test` publishes the compiler pair and generates
parity fixtures but does not launch Chrome. Packages are written to `zig-out/roclet.zip` and `zig-out/roclet-headless.zip`.

With Node.js 22+ and Chrome installed, run the browser-side unit tests and
individual pages from the command line, for example the startup (loading state,
startup errors, favicon and tab title) and notebook UI checks. Self-hosted
(`-Dllvm=false`) artifacts are several times slower, so give them a longer
`--timeout`:

```sh
node --test tests/*.test.mjs
node tools/browser-check.mjs --page web/startup-conformance.html --timeout 180000
node tools/browser-check.mjs --page web/edit-ui-conformance.html --timeout 180000
node tools/browser-check.mjs --page 'web/edit-ui-conformance.html?compact' --timeout 180000
```

For additional checks in headless Firefox and WebKit, start `zig build serve`
in a separate terminal. Install Playwright and its browsers in a temporary
directory. This keeps the Roclet build independent of npm.

```sh
checks=$(mktemp -d)
npm install --prefix "$checks" playwright
"$checks/node_modules/.bin/playwright" install firefox webkit
PLAYWRIGHT_PATH="$checks/node_modules/playwright" node tools/test-browser-engines.mjs --base-url http://127.0.0.1:4173/
```

Each suite uses a fresh browser profile and prints one JSON record. Pass
`--engines firefox --suites writes,editor,compact` to rerun a subset.
`FIREFOX_PATH` and `WEBKIT_PATH` override the Playwright executable paths.
The compact checks use a narrow viewport. The `touch` suite emulates a tap,
enters mixed-direction text, then verifies accessible names and keyboard focus.
Safari, physical mobile keyboards and assistive technologies need separate
device checks.

### Homepage and editor checks

After preparing the compiler, run `zig build test-site` with Python 3 available.
The runner first uses the pinned compiler to run `roc test --opt=dev` on
the four page entry points and `site/notebook.roc`. Put a small `expect`
with a `##` description next to the rule it checks. Use the roc-star suites
in `tests/home` for event sequences, generated inputs and scaling checks.

The runner stages Joy's pure modules from the resolved Joy 0.36.0-rc.1 release
so roc-star 0.12.1 drives the same `Home`, `Studio` and `Formats` TEA modules
as the browser, inspecting `Html(msg)` trees with `joy-html`'s `Query` module.
When updating Joy, match the `joy-html` URL in `tests/home/main.roc` and
`site/prerender.roc` to the platform's `html` dependency.

The editor tests dispatch menu events through `Studio.update`, including
repeated commands, disabled controls and format changes. The playground tests
cover exact format round trips, editing after conversion, preview and downloads.
Tests of the synchronous modules used by `site/notebook.roc` model
CodeMirror cursor motion, selection, shortcuts and suggestions, notebook
history, clipboard operations, generated cells, attachments, side-by-side
panels, worker cancellation, package prompts, snippet insertion and widgets.
The homepage examples cover recents, removal and focus, project links, file
opening, failures, retries, out-of-order replies and opening a second
notebook after returning with the browser's Back button.

The synchronous editor module and the notebook compiler have separate jobs.
`web/ports/roc.mjs` calls the editor while a browser event is still in progress.
For example, Roc decides whether an arrow key moves within the current cell
or crosses to the next one. CodeMirror measures visible lines and applies
the selection. For offscreen lines, the adapter groups cursor goals by
destination and supplies grapheme boundaries. `Editor.columns` resolves
each group in one forward pass, accounting for tab stops. A single keypress
reuses Roc's decision for cursors with the same selection and boundary state.

Each notebook has its own draft state. The host passes its encoded state
back to `Draft.dispatch` with each event. The state and the functions that
advance it are private to `site/Draft.roc`. Roc advances revisions, chooses undo
and redo operations, schedules automatic checks and decides which worker
replies to publish. One clock state distinguishes idle, armed, waiting for
a foreground operation and deferred during startup. A save receipt identifies
the loaded notebook generation, content revision and save attempt. The
workbench checks both panels' receipts again after reading the draft that
will replace the left panel. Dialogs and exports check the generation and
revision, so an autosave of the same text can finish while a picker is open.

On a text change, CodeMirror supplies pre-edit UTF-16 ranges and a selection
in the resulting document. `Document.dispatch` checks the delivery order and
edit envelope, then names the fields the browser can replace. The host binds
the text tree to its previous field and tracks mixed line endings separately.
`Document.move` orders undo and redo handles. The host retains the immutable
records and releases handles absent from the new timeline. Automatic saves
coalesce until 150 ms of idle time or an explicit flush. A v1 save, a compiler
request or an export can still require the entire current text.

The Studio toolbar receives a summary of both panels through
`roclet/studio/workspace`. Each command names the active slot, draft and
workspace binding. Changing tabs, reopening a draft or switching between
tabs and side-by-side panels invalidates earlier commands. The host checks
the live panels again before launching a picker or saving a file. Opening
the editor twice in the same page returns the original startup promise.

`Panel` computes card visibility, selection, cell edits and how to present
current, provisional and stale outputs. It validates cell kinds and translates
edit requests into a split, merge or change of kind. The browser retains
document and undo payloads, attachment blobs, live views, workers, timers
and storage handles. It applies the returned changes to those objects and
copies results before the next call reuses the module's scratch memory.

`Search` finds exact and ASCII case-insensitive literals and computes match
navigation and replacement plans. A disposable worker uses the browser's
ECMAScript engine for regular expressions and Unicode case folding. It
supplies capture ranges and UTF-8 costs to Roc. The editor only expands an
accepted plan. Searches stop above 10,000 matches and replacement plans
must fit the 256 KiB notebook limit. The worker timeout of 1.5 seconds
contains slow expressions. Arbitrary regular expressions can still take
superlinear time.

Run `zig build fuzz-site` for 1,000 mutation attempts per property. The runner
checks for 38 properties and keeps corpora and reports under
`.toolchain/home-oracles/`.

CI measures 36 operations on an optimized, uninstrumented build. Each sample
times a Signals event or editor operation, excluding fixture construction
and DOM checks. The five input sizes span at least 16×. The editor sweeps
include draft event sequences, cell edits, card and result updates,
reordering, insertion, attachment paths, many cursors on long lines,
source offsets, literal search, replacement plans, worker events, release
URLs, widget source generation and snippet name collisions. Additional sweeps
measure switching between two loaded panel titles and displaying playground
messages.
Every workload must receive a roc-star verdict within its linear ceiling.
The runner also rejects superlinear findings and more than 20% growth over
the smallest case in allocations, requested bytes or peak live bytes per
unit. When roc-star uses hardware instructions as its primary metric, per-unit
instruction counts must also stay within 10% of the smallest case or decrease.
Inspect `.toolchain/home-oracles/bench/bench.json` for the measurements.

After building, run `node --test tests/*.test.mjs` for the WebAssembly boundary
and browser-side logic, including delayed storage failures and edits during
panel closure. The CodeMirror adapter tests count character reads and array
shifts during movement and remeasurement with up to 1,024 cursors.
`node tools/test-browser.mjs` runs the real CodeMirror views in Chrome on
desktop and compact layouts. It also checks worker reuse and offline startup.

### Comparing the editor with JavaScript

After `zig build package`, run `node tools/compare-editor.mjs 6` with Node 22+,
Zig, Roc and Chrome. Set `CHROME_PATH` to the browser executable and
`ROCLET_ROC` to the absolute path of the pinned Roc CLI if either is outside
your search path. Use the same compiler that built the site. Keep both
`8476cc5` (JavaScript) and `ff07f6d` (pre-gate Roc) in your checkout's history.
The runner extracts each baseline to a temporary directory and builds the
historical editor, Studio and homepage. All three arms share the notebook
compiler, CodeMirror files, viewport and HTTP server settings.

For a comparison with another Signals build, set `ROCLET_COMPARE_PREVIOUS`
to its full 40-character Git commit ID. This replaces the `ff07f6d` arm in
both `compare-editor.mjs` and `compare-compiler-service.mjs`. The worker
comparison uses the current editor Wasm across all JavaScript adapters, so
choose a checkpoint with compatible session commands.

Each round uses three fresh Chrome profiles. The runner reverses and rotates
the order across rounds. It verifies saved text and revision, undo and redo,
insertion positions, cursor destinations, recovery identity, chart values,
frame retention and independent output reuse. A mismatch fails the run.
The JSON includes raw timings, session medians, p50 and p95 in milliseconds,
host information and transferred resource bytes. A ratio above 1 means the
candidate took longer than the original JavaScript editor.

- `ready` measures cold navigation to a blank notebook over unthrottled
  localhost. `recovery` measures a repeat navigation to that saved notebook.
  Assets have a 60-second HTTP cache lifetime.
- `type` measures synchronous CodeMirror dispatch. `saved` includes an explicit
  flush through IndexedDB. `paint` extends the same measurement through two
  animation frames, a paint opportunity. `undoRedo` measures both actions
  together. Automatic execution is off. Chrome clock resolution can dominate
  differences of a tenth of a millisecond.
- `scroll` measures jumping between opposite ends of a 500-line cell through
  two animation frames. `chart` measures a slider change through Plotly drawing,
  `evaluation` measures dispatch to worker completion and `worker` records the
  worker's own timer. These use the same small Plotly figure on every build.
- `homeCold` and `homeWarm` measure the first recent link on consecutive
  homepage navigations after editing. The runner clears the HTTP cache before
  the first navigation and retains the same recent drafts. Transfer totals use
  the Navigation and Resource Timing entries, including HTTP headers.
- `select500`, `reconcile500` and `changedKeys500` separate a selection
  from refreshing unchanged and reversed key lists. `insert500` finds
  insertion positions among 250 editable and 250 generated cells.
- `move1` through `move512` exercise real CodeMirror selections and
  transactions with simulated offscreen geometry. The destination line
  grows with the cursor count. These batched timings exclude browser paint.

Run on an otherwise idle machine. Use the roc-star growth checks above for
the scaling gate. Absolute browser timings vary with hardware and load.

## Save, open, and share

- **Browser autosave** keeps a local draft. Downloaded files stay unchanged.
- **File → Download a copy** saves a Roc or Markdown notebook. Open it later with **File → Open**.
- **File → Open GitHub Gist… → Copy Roclet link** creates a public Roclet editor link
  for the Gist URL or ID you enter. You can also find this button under **File → Export & share**
  after importing a Gist. A revision URL pins that version. Otherwise the link opens the
  latest version on GitHub. Anyone with the link can read the Gist, including a secret Gist.
  To share local edits, download a bundle.
- **File → Export & share** creates a portable bundle, a static HTML report, or an interactive site.
  Reports open directly and include math fonts. Interactive sites need a static server.
- Bundles can include results, but imported results remain unverified until you run them.
- **File → Project files** adds ordinary Roc modules and text file imports beside
  the notebook. These sources are autosaved, undoable, and included in Roclet
  bundles. A single `.roc` or `.md` download leaves those files out.
- If autosave fails while switching notebooks or closing a panel, choose
  **Download a copy** in the warning. For notebooks with project files or
  attachments this downloads a complete `.roclet.zip` bundle. Check the
  download before retrying. If you edit again, save the new revision first.
- Expand **App header** above the notebook cells to edit package declarations
  and imports as ordinary Roc source. Header edits auto-run, autosave, and undo
  like cell edits. The card starts collapsed and remembers whether you left it expanded.
- Put `expect` assertions directly in code cells. Run all executes them; Run cell
  executes the selected cell's tests. The notebook shows passed/failed tests
  beside their source, and dependency edits rerun affected tests. Failed tests
  keep independent results visible. Tests in imported packages do not run.
- Declare packages in the notebook's app header using normal Roc dependency
  syntax. Roclet tries downloading directly. If the host blocks browser access
  or the download fails, a **Load package bundle** dialog links to the original
  archive. Download the `.tar.zst`, click **Load bundle…**, and select the file.
  Roc verifies its content hash before using or caching it, then resumes the
  notebook. An incorrect file can be retried; Cancel leaves the notebook editable.
  Additional dependencies may request their own bundle. Verified packages are
  cached locally for reuse without a network connection.

For example, attach `Shapes/Wall.roc` and import it with `import Shapes/Wall`.
A text attachment can be imported with
`import "data/message.txt" as message : Str`. Editing or removing either kind of
file invalidates the results that depend on the workspace.

The [demos](../demos/README.md) have **Open demo** links for the hosted app.
For local use, download the source file and open it in Roclet. The
[meeting-window demo](../demos/06-meeting-windows.roc) uses the released roc-time
0.2.0 package. Download and load its bundle when prompted on first use. With the
bundled server running, open
<http://127.0.0.1:4173/web/edit.html?example=meeting-windows>.

Roclet's native runner accepts notebooks too:

```sh
./zig-out/bin/roclet run demos/01-reactivity.roc
```

Downloaded `.roc` notebooks are ordinary runnable Roc programs, including the demos:

```sh
roc demos/01-reactivity.roc
roc demos/02-coding-puzzle.roc
```

Final cell expressions become named outputs, and a generated `main!` prints them
in notebook order. Downloads are checked first; fix reported errors before
exporting. Browser autosave still keeps unfinished drafts.

Rich-output notebooks import the content-addressed [Display package](../vendor/roclet-display/README.md).
Ordinary Roc downloads and caches it on first use; no adjacent `Display.roc` is
needed. Roclet includes this exact package's implementation in its native and
browser runtimes, so running notebooks in Roclet still works offline.

## Hosting on GitHub Pages

The public app is **https://ageron.github.io/roclet/**. **Roclet CI** builds and
checks pull requests and pushes to `main`: native tests, JavaScript tests, browser
conformance, and packaging all run in the same workflow. Its **Build, test, and
package** check should be required by the repository's `main` branch rule, with
pull requests and up-to-date branches required before merging. These repository
settings must be enabled by a maintainer; workflow files alone do not protect a
branch.

After a successful CI run on `main`, **Deploy Roclet** downloads that run's
`roclet-site` artifact and publishes it. Deployment does not rebuild the compiler
or rerun tests. Failed CI and superseded commits cannot replace the live site;
PR artifacts are never deployed. No execution server is needed.

CI installs the Zig version in `compiler.lock.json` and prepares the pinned Roc
compiler. Native and WASM engines have a separate cache keyed by their source,
dependencies, compiler build tools and `ci/engine-build.env` settings. A UI or
demo edit, Display release URL update, or Display module change reuses these binaries; an engine input change builds a new pair. Native CI builds use
an explicit baseline x86-64 target so binaries work across hosted runner CPUs.

Downloaded Zig dependency sources (`zig-pkg/`) have a separate exact-key cache,
limited to 1 GiB uncompressed before saving. Intermediate build outputs, the
prepared compiler checkout, and Zig's global cache are not persisted: restoring
an accumulated build cache can exhaust the runner's disk during extraction.
Tests and tools rebuild as needed and reuse Zig's cache within the job. Every
run still checks the current notebooks, runs browser tests, and regenerates
manifests, parity reports and site packages. Disk usage is logged at the start
and end of the job.
The `-Dcached-engines=.engine-cache` build option is for CI's exact-input cache;
normal local builds let Zig manage compilation as before.

The run summary includes native build/cache timings and durations for every
browser suite. Browser suites run two at a time with independent Chrome profiles
and servers; set `ROCLET_BROWSER_JOBS=1` for serial local troubleshooting.

The first cold build still takes longer. CI declares a 14 GiB memory estimate
per compiler build so Zig can schedule the native and WASM compile steps within
the runner's 16 GiB. Other build jobs remain parallel; local builds keep their
default scheduling.

To redeploy the current verified site without rebuilding, use **Actions → Deploy
Roclet → Run workflow** and supply the successful `main` CI run ID. In **Settings →
Pages**, the publishing source must be **GitHub Actions**.

For manual hosting elsewhere, `zig build package` creates
`zig-out/roclet-pages.zip`. Extract the archive and serve its contents over HTTPS,
preserving relative paths. It contains the compiler, demos, and offline assets.

### Package downloads on a static host

No application backend is required. Roclet first checks its
[static package mirror](../web/vendor/roc-packages/README.md), which includes all
bundled demo dependencies and a curated collection of common libraries. The
unchanged archives are served alongside the editor, using a manifest that maps
exact upstream URLs to local files. No notebook imports need rewriting. Roc
verifies the original content hash before installation and browser caching.
Archives load only when needed during normal use; **Prepare for offline use**
also caches the complete mirrored collection.

For packages outside the mirror, the default
[`web/package-config.json`](../web/package-config.json) uses the public
[Roclet package fetcher](https://roclet-packages.roclet-package-fetcher.workers.dev/health)
for GitHub release archives. Set `"endpoint": null` to disable the public service,
or configure your own endpoint. Other hosts are fetched directly; hosts that
permit CORS work automatically. GitHub release downloads do not permit direct browser CORS requests;
Roclet then offers a link to download the archive through the browser and a
**Load bundle…** file picker. The file is read locally and verified by Roc against
the hash in its original package URL before use or caching. A file picker is an
explicit user permission to read a local file and does not require host CORS.

For an unmirrored package that cannot download automatically, load each missing
dependency when prompted. Later runs and worker restarts reuse
verified archives from browser storage. This flow works on GitHub Pages and
other completely static hosts, including when no proxy has been deployed.

### Optional automatic package proxy

To download unmirrored GitHub release packages automatically, configure a proxy endpoint.
The repository includes a [public Cloudflare Worker fetcher](../services/package-fetcher/README.md)
that can be deployed independently of the static website. It verifies the Roc
content hash, caches successful downloads, and imposes size, time and request
limits. Static mirror entries still take priority. On a public-service failure,
Roclet tries the original host and then offers manual loading; a short cooldown
avoids retrying the unavailable service for every dependency. Automatic package
downloads pause the notebook execution timeout.
The status bar identifies the package and version, reports received bytes and
verification, and shows short retry waits. Temporary busy responses get bounded
retries before manual loading. Browser workers and tabs coordinate downloads
through Web Locks and verified browser storage when available; each compiler
still verifies the archive independently. Stop remains available while waiting.

The existing Zig server is an alternative deployment:
The bundled server already exposes `/api/packages/`; for local use, set
`"endpoint": "../api/packages/"` in `web/package-config.json`. For an external
service, run the same server behind HTTPS:

```sh
./roclet-serve serve-static . 4173 --proxy-only --bind 0.0.0.0
```

Put an HTTPS reverse proxy in front of that port and set `endpoint` to its public
URL, for example `"https://packages.example.org/api/packages/"`. Keep the trailing
slash. Configure the endpoint **before** running `zig build package`; repackage
after configuration changes so the offline manifest matches the published bytes.
GitHub Pages cannot run either proxy itself. The Worker has its own deployment
instructions; manual bundle loading remains available if a service fails.

The Zig service accepts only GitHub `.tar.zst` release archives with Roc content
hashes. It validates redirect destinations and archive hashes, limits archives
to 32 MiB, allows four simultaneous requests, and applies a 30-second download
deadline. Its memory cache holds at most eight archives and 64 MiB. Public CORS
responses allow the browser app to use a separately hosted endpoint. Notebook
sources and compilation stay in the browser; only archive downloads use the
service. Browser cache identities retain the original package URLs.

Existing offline users can prepare the updated version through
**File → Offline & storage**, then close all Roclet tabs and reopen.

## Publish a server release

Run **Release Roclet server** from GitHub Actions on `main`, specifying a version
such as `0.1.0` and the run ID of a successful **Roclet CI** run for that exact
commit. The workflow reuses that run's tested browser site, builds and smoke-tests
the server on macOS (Apple Silicon and Intel), Linux (ARM64 and x64), and Windows
(x64), then publishes all archives and `SHA256SUMS` together under `server-vVERSION`.
It refuses a site from another commit or an unsuccessful CI run.
