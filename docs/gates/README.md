# Notebook integration evidence

For the subsequent JavaScript cleanup, see the
[matched before and after measurements](cleanup/README.md) and
[source guide](../architecture/source.md).

This is the review record for [draft PR #15](https://github.com/ageron/roclet/pull/15)
and the [December handoff](https://gist.github.com/lukewilliamboswell/4b365e5242966eeaa84c58b62b43aeaf#file-03-handoff-md).
The integration keeps Signals 0.10.1, CodeMirror, IndexedDB v1, full compiler
responses and one worker per panel. A single compiler slot remains opt-in.
These results do not constitute release approval.

## What was exercised

| Gate | Evidence | Boundary |
| --- | --- | --- |
| 0. Existing data | Old writer → candidate → old writer, hidden recents, Blob bytes, competing tabs, quota, lost receipts, interruption during repair, offline re-entry and rollback. Gist and bundle outputs stay inert until Run. Stale widget messages cannot write. | The previous verified release is kept until the new compiler starts and the first parse succeeds. |
| 1. One edit | Both orders of 5 → 6 → 7, one CAS chain, duplicate edits, dropped acknowledgements, undo and redo, rejection before and after view mutation, overlapping composition and navigation, module edits and local recovery. | CodeMirror holds persistent text trees. A full v1 save, export or compiler snapshot can materialize the text. |
| 2. Whole site | Home, installation guide, format playground, editor, early picker, both panels, narrow tabs, clipboard denial, Gist links, search, snippets, export and the legacy redirect under a deployment prefix. | Signals observes a coherent workspace and binds commands to the active session. Native picker and DOM effects stay in the browser. |
| 3. Compiler | Real workers, stale tickets, cold and warm results, changed files, removals, diagnostics, interrupted mounts, traps, package prompts, timeout, replacement and two-panel pressure. | A failed mount discards the worker. The next valid job rehydrates the workspace. No result deltas are enabled. |

The synchronous Roc reducer accepts or refuses writes, selects changed fields,
orders undo handles and decides which saves and results count. JavaScript
retains the serialized reducer state and immutable payloads, applies accepted
field changes and owns CodeMirror, IndexedDB transactions, Blob handles,
service workers, clocks, pickers and worker transport. It also provides DOM
measurement, rich output adapters and the bounded ECMAScript regex worker.
The native replay exercises text, selection, input, project changes and
history with recorded receipts. Rebuilding the complete browser application
from a native event log and retaining all document payloads inside the Signals
host remain outside this evidence.

## Reproduce

The implementation under test is [816e174](https://github.com/lukewilliamboswell/roclet/commit/816e17450c78f4ca8cb9937a753e4db1881bc178).
The recorded standalone editor and site builds ran at `38d210c` and the
roc-star checks ran at `6671429`. Their Roc sources and build inputs are
identical to the corresponding files in the tested implementation. Packaging
rebuilt the site at `816e174`. The timing samples contain no notebook
source or attachment bodies.

Use the [build instructions](../installation.md#build-from-source), including
the pinned Roc CLI for `ROCLET_ROC`. Keep both historical commits available
locally for the comparison runners. The additional engine runner uses an
external Playwright installation.

```sh
zig build editor -j1
zig build site -j1
zig build test-site -j1
zig build fuzz-site -j1
zig build test -j1
zig build package -j1
node --test tests/*.test.mjs
node tools/test-local-project.mjs
node tools/browser-check.mjs --page web/m3-conformance.html --timeout 180000
node tools/browser-check.mjs --page web/edit-ui-conformance.html --timeout 180000
node tools/test-browser.mjs
node tools/test-browser-engines.mjs --base-url http://127.0.0.1:4173/
python3 tools/measure-native.py
node tools/compare-editor.mjs 6
node tools/compare-compiler-service.mjs 5 20
```

Run the cross-engine command with a separate local server serving the checkout
at the indicated address. For example, use `zig-out/bin/roclet-serve serve-static . 4173`.
The native RSS sampler needs Python 3.11+ on Linux or macOS. Each compressed
JSON file can be read with `gzip -dc FILE.json.gz | python3 -m json`.

## Correctness and growth

- Zig 0.17.1, Roc `77e47682872e94e7e699eed61a0ae614a6d0d0e7`,
  LLVM ReleaseFast native and Wasm engines. The in-process tests use the
  default self-hosted backend on x86-64. The editor and Signals apps use
  Roc size optimization. The CLI emitted warnings including duplicate
  definitions in dependencies and unconditional conditions in fixture checks.
- 180 native document contracts and 84 reactive responses passed. Chrome
  compared 274 complete responses, including 124 fresh worker runs.
  The Node run passed 200 tests with zero skips. The real local server
  dispatched one evaluation for changed imports with unchanged notebook text.
- Both site archives passed length and SHA-256 checks for 177 offline assets
  and the ordered release manifest. All three archives passed CRC checks.
  An extracted Linux x64 server release served the required resources.
- 43 inline Roc tests, 118 examples and 38 roc-star properties passed.
  The fuzz run attempted 38,000 cases, accepted 36,577 and rejected 1,423.
  The final [growth samples](growth.json.gz) cover 36 workloads, each with
  five sizes spanning 16×. All points were measured and included in judged
  Linear fits. Relative to each smallest case the largest per-unit increases
  were 0.44% for instructions, 11.8% for allocated bytes and 12.54% for peak
  live bytes. No per-unit allocation count increased.
- The independent Zig root test checks 128 through 2,048 roots. It checks
  order, unplaced events and actual visit counts in fresh, reused and mixed
  merges, and caps normalized scratch bytes, allocation count and arena
  capacity at 120%. Arena capacity is a proxy for peak scratch use.
- The browser trace from 256 through 4,096 consecutive edits saw three
  UTF-16 units exposed through CodeMirror stringification per inserted ASCII
  character including the final save. Each trace performed one durable write.
  A second sweep retained 100 history entries at 128 undo groups. The range
  tests cover coincident cursors, 64 through 1,024 separate carets, combining
  marks and UTF-16 emoji pastes. The panel tests observed zero synchronous DOM
  mutations in unrelated cards with 500 cells or 256 KiB of neighboring text.

The native instruction and allocation checks cover the Roc workloads. Browser
counters cover specific adapter reads and writes. They do not account for
all internal editor allocations, background syntax work or every possible
dependency graph. These measurements establish bounds on the sampled traces.

## Browser results

All 40 Chrome suites passed, including 67 editor UI checks in each layout
and the compiler service in both modes. Wall Area used 88,473,600 bytes
(84.375 MiB) of warm median Wasm capacity against a 256 MiB budget. The
[check summaries](checks.json.gz) include the adapter manifest, archive
digests, per-suite results, document counters and workspace measurements.

The initial cross-engine pass completed 17 of 17 Firefox 151.0 scenarios
and 16 of 17 Linux WebKit 27.2 scenarios. In WebKit a retry in the tab that
had just shown a blocked rollback could still see that tab in the worker's
client list. WebKit did not supply the replaced client ID. The worker
refused to switch while there appeared to be another live editor. Closing
**every Roclet tab**, then using a fresh tab in the same profile, passed
three consecutive WebKit runs and a Firefox rerun. Only the test and
instructions changed at [a6a1c28](https://github.com/lukewilliamboswell/roclet/commit/a6a1c28d6cf57995c2c44da9812f2cc45558bc64).
The production guard and the assets stayed unchanged. See the
[verified scenarios and individual runner versions](engines.json.gz)
and [build and test output](verification.json.gz), including the original
WebKit failure. Local filesystem roots in the logs are abbreviated.

## Editor measurements

The [raw editor observations](editor.json.gz) compare upstream JavaScript
`8476cc5`, the earlier Signals build `ff07f6d` and the candidate. Six rounds
used a fresh Chrome profile per build with rotated and reversed order on an
AMD Ryzen 7 9700X Linux x86-64 desktop with 30.5 GiB RAM. Chrome was
153.0.8010.52. The notebook compiler is the same stripped LLVM ReleaseFast
Wasm in all three arms. Both Roc site builds used the same pinned CLI.
Low-priority WebKit rollback investigations overlapped part of this run.
These timings are diagnostic. The navigation samples are small and their p95
is the slowest observation.

Times are p50 / p95 in milliseconds. The count is per build. A paint
opportunity spans two animation frames following a requested durable flush.
The chart fixture uses a small Plotly trace and checks reuse of an independent
root. It differs from the Plume probe in the earlier PR measurements.

| Action | Count | JavaScript | Earlier Signals | Candidate |
| --- | ---: | ---: | ---: | ---: |
| Blank editor, cold | 6 | 179.1 / 194.2 | 258.6 / 288.3 | 264.2 / 276.2 |
| Recovery, warm | 6 | 96.9 / 105.0 | 125.2 / 138.8 | 125.7 / 129.4 |
| Synchronous typing | 180 | 0.5 / 0.8 | 0.6 / 0.9 | 0.6 / 0.9 |
| Through save | 180 | 1.3 / 2.1 | 1.4 / 2.0 | 1.7 / 2.3 |
| Through paint opportunity | 180 | 33.3 / 33.5 | 33.3 / 33.5 | 33.3 / 33.9 |
| Undo and redo | 120 | 1.3 / 1.4 | 1.3 / 1.5 | 1.2 / 1.4 |
| Scroll | 120 | 33.3 / 33.5 | 33.3 / 33.7 | 33.3 / 33.8 |
| Evaluation | 120 | 36.8 / 50.6 | 37.2 / 48.6 | 37.8 / 49.6 |
| Input to chart drawn | 120 | 42.1 / 58.3 | 42.5 / 57.2 | 44.0 / 56.8 |
| First recent link, cold | 6 | 30.1 / 40.6 | 97.8 / 111.4 | 103.0 / 115.6 |
| First recent link, warm | 6 | 7.6 / 9.7 | 37.7 / 42.6 | 35.1 / 41.3 |

The candidate still took longer than main to start the editor and show
recent links. Explicit durable saves were also slower. The following
navigation and resource transfers are KiB over localhost including HTTP
headers. All six measurements per row had the same p50 and p95 to 0.1 KiB.
The cold homepage run cleared the HTTP cache while retaining IndexedDB.

| Transfer | JavaScript | Earlier Signals | Candidate |
| --- | ---: | ---: | ---: |
| Cold editor | 27,769.2 | 30,197.5 | 30,289.2 |
| Warm editor | 53.4 | 36.0 | 36.4 |
| Cold homepage | 228.7 | 2,631.3 | 2,644.8 |
| Warm homepage | 0.3 | 0.3 | 0.3 |

## Native bridge

The [native samples](native.json.gz) measure the candidate LLVM ReleaseFast
binary on the same Linux desktop. After one warmup per size, 15 fresh
processes per size evaluated independent numeric outputs. Every root and
value was checked. Times include process startup. The earlier Apple silicon
measurements are a separate hardware series.

| Outputs | p50 / p95 wall ms | p50 / p95 peak RSS MiB | Response bytes |
| ---: | ---: | ---: | ---: |
| 10 | 31.0 / 33.3 | 73.3 / 73.5 | 15,521 |
| 30 | 34.2 / 35.1 | 76.3 / 76.4 | 44,301 |
| 60 | 39.1 / 42.1 | 82.7 / 82.7 | 87,473 |

## Compiler service

The [worker samples](compiler.json.gz) use the same Chrome desktop, editor
Wasm and LLVM ReleaseFast compiler across four JavaScript adapters. Five
sessions per adapter ran in alternating order. Each session started two
panels together, then raced 20 slider changes against 20 manual runs with
different contents at the same imported path. Dispatch order alternated.
The first pair counts as cold. Later rounds include any worker restarts.
Import and restore times include opening a new session and evaluating a
local package. Each entry gives p50 / p95. Counts are per adapter.

| Metric | Count | JavaScript | Earlier Signals | Per panel | Single slot |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cold round trip, ms | 10 | 750.8 / 847.8 | 750.4 / 853.0 | 752.7 / 781.3 | 914.1 / 1101.0 |
| Automatic, ms | 100 | 29.0 / 55.8 | 29.0 / 53.1 | 29.4 / 51.4 | 43.5 / 250.3 |
| Manual, ms | 100 | 17.8 / 30.3 | 17.9 / 29.8 | 17.4 / 31.9 | 21.9 / 253.1 |
| Queue, ms | 200 | 0.0 / 0.1 | 0.0 / 0.2 | 0.0 / 0.1 | 0.1 / 29.7 |
| Package import, ms | 5 | 230.2 / 255.9 | 232.8 / 244.3 | 235.5 / 240.7 | 223.3 / 227.2 |
| Package restore, ms | 10 | 191.0 / 200.2 | 189.9 / 196.2 | 192.7 / 201.4 | 187.7 / 191.5 |
| Peak browser PSS, MiB | 5 | 935.3 / 973.1 | 941.2 / 1003.7 | 913.4 / 925.6 | 846.9 / 862.8 |
| After close PSS, MiB | 5 | 621.7 / 622.7 | 627.1 / 628.2 | 627.9 / 655.7 | 615.1 / 618.0 |
| Warm compiler Wasm, MiB | 5 | 204.3 / 204.3 | 204.3 / 204.3 | 204.3 / 204.3 | 87.5 / 87.5 |
| With attachments, MiB | 5 | 300.4 / 300.4 | 300.4 / 300.4 | 300.4 / 300.4 | 108.4 / 108.4 |
| After removal, MiB | 5 | 300.6 / 300.6 | 300.6 / 300.6 | 300.6 / 300.6 | 44.4 / 44.4 |

Linux proportional set size (PSS) samples cover the Chrome process tree
every 250 ms. Shorter peaks can be missed. The last sample within 300 to
1,000 ms of closing the sessions includes the still-open browser. The last
three rows sum Wasm capacity for resident workers. Each panel transferred
16 MiB on first attachment use and zero bytes on the repeat. Removal left
the per-panel workers at their high water mark. Closing them reduced live
compiler capacity to zero. Both candidate modes reported zero resident,
running and waiting handles after disposal.

Across 210 timed jobs per adapter, requests totaled 69,355 bytes each.
The three per-panel adapters each returned 631,430 bytes and transferred
4,390 file bytes. The single slot returned 637,670 bytes and transferred
6,290 file bytes. Each session started 22 fresh workers for those jobs
with one slot versus two with per-panel workers. Including the separate
attachment checks, the single slot switched panels 25 times per session.
It reduced memory at the cost of much slower p95 responses. Keep one
worker per panel by default.

## Limitations and rollback

The measured comparisons use one Linux desktop. Firefox and Linux WebKit
runs cover behavior. Touch emulation and accessible-name and focus checks
do not establish physical keyboard, screen reader or mobile IME usability.
Safari, real mobile candidate selection, manual assistive technology, an
independent security review and cross-device timing remain open. The
retained native startup and memory regression and Plume latency in the
[earlier PR measurements](https://github.com/ageron/roclet/pull/15)
still need investigation. A same-compiler UI comparison cannot settle them.

On suspected lost input or stale execution, stop work and preserve the
visible text. Use **Download pending text** if offered and export a bundle
for attachments. Remove `?compiler=single` to restore per-panel workers.
For a failed offline boot, close every Roclet tab and open a fresh tab at
`web/edit.html?controller=previous` at the same origin and path prefix.
This requires the previous verified cache to still be present. Otherwise
restore the verified deployment on the same origin and refresh the offline
installation. Keep the v1 draft database. See the
[offline recovery instructions](../installation.md#work-offline).
