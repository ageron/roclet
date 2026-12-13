# Browser code cleanup

The [implementation](https://github.com/lukewilliamboswell/roclet/commit/2939c574cd083bf594e04a79a139a104ac7326be)
uses [812f2b9](https://github.com/lukewilliamboswell/roclet/commit/812f2b90e8951bf89bf3f22a7546f8851bb4f112)
as the pre-cleanup checkpoint. See the [source guide](../../architecture/source.md)
for ownership and the [integration record](../README.md) for the earlier
measurements and rollback procedure.

## Changes to the browser boundary

- The tab status and toolbar use one Roc workspace. The unused JavaScript
  format draft and status helper were removed. Tests now exercise the
  production session, format model and Studio summaries.
- Roc decides whether a command requires an exact save receipt or the
  same content revision. It owns the history cap, compiler watchdog and
  queued automatic request replacement. JavaScript retains snapshot and
  Blob handles, timers, IndexedDB transactions and worker transport.
- Each panel owns its search worker and editor views. A provisional edit
  prevents applying search results. The internal `startNotebook()` promise
  resolves to the workspace. Its `dispose()` closes all panels and shared
  resources. Individual notebooks no longer override their disposer.
- Browser checks live in `tests/browser/`. The existing launcher URLs in
  `web/` and the independent v1 client fixture are preserved. Neither
  test scripts nor conformance pages are in the release archives.

## Distribution

These are uncompressed bytes in the offline asset lists, excluding the
generated release catalog and worker. Top-level JavaScript includes the
Signals loader and excludes vendored libraries. Extracting search added a
module, increasing the number of listed assets from 177 to 178.

| Bytes | Before | After | Change |
| --- | ---: | ---: | ---: |
| Top-level web modules | 404,214 | 400,811 | −3,403 |
| Editor Wasm | 303,031 | 301,211 | −1,820 |
| Studio Wasm | 1,798,049 | 1,795,295 | −2,754 |
| All offline assets | 45,407,723 | 45,399,746 | −7,977 |

## Checks

The [build results and manifests](builds.json.gz) include 113 Zig test
steps, 370 package steps, 202 Node tests with zero skips, local project
checks and 178 verified assets in each site archive. The standalone editor,
site, roc-star and fuzz runs used `e095733`. The Roc sources and test
inventory match `2939c57`, where the site was rebuilt for packaging.
The distributed manual includes the new comparison option.

All 46 inline tests and 118 examples passed. The 38 properties completed
38,000 fuzz attempts with 36,631 accepted and 1,369 rejected inputs.
All 36 [growth workloads](growth.json.gz) met the Linear ceiling with
five sizes over 16×. Across those points the largest per-unit increases
from the smallest case were 2.52% for instructions, 11.8% for allocated
bytes and 12.54% for peak live bytes. Allocation counts per unit did not
increase.

All [40 Chrome suites](checks.json.gz) passed, including 68 UI contracts
in each layout. The Wall Area warm median was 84.375 MiB against the
256 MiB budget. [Firefox 151 and Linux WebKit 27.2](engines.json.gz) each passed all 17 scenarios, including fresh-tab rollback.

## Matched measurements

The [editor](editor.json.gz) and [compiler service](compiler.json.gz)
comparisons use Chrome 153 on the same Ryzen 7 9700X Linux desktop with
30.5 GiB RAM. The adapter was built with Zig 0.17.1, LLVM ReleaseFast.
Roc used size optimization. Browser verification overlapped the beginning
of the editor run and a separate build was active on the machine. Small
differences should be treated as diagnostic. Column values show p50 / p95
milliseconds. Sample counts are per build.

| Operation | Count | JS main | Before cleanup | After cleanup |
| --- | ---: | ---: | ---: | ---: |
| Cold editor | 6 | 209.9 / 283.0 | 306.5 / 349.6 | 290.6 / 367.1 |
| Recovery | 6 | 101.3 / 114.2 | 129.0 / 135.3 | 132.2 / 136.1 |
| Key through save | 180 | 1.7 / 2.0 | 1.8 / 2.2 | 1.8 / 2.3 |
| Key through paint opportunity | 180 | 33.3 / 33.4 | 33.3 / 33.4 | 33.3 / 33.4 |
| Undo and redo | 120 | 1.0 / 1.3 | 1.0 / 1.4 | 1.0 / 1.3 |
| Scroll | 120 | 33.3 / 33.5 | 33.3 / 33.4 | 33.3 / 33.4 |
| Input to chart drawn | 120 | 44.1 / 62.2 | 44.1 / 59.6 | 44.4 / 63.1 |
| Evaluation | 120 | 38.2 / 54.0 | 38.3 / 52.5 | 38.6 / 53.8 |
| First recent link, cold | 6 | 32.4 / 33.9 | 102.6 / 111.3 | 108.4 / 114.9 |
| First recent link, warm | 6 | 7.9 / 8.9 | 39.6 / 73.1 | 40.9 / 43.2 |
| Cold compiler | 10 | 773.4 / 851.3 | 766.7 / 839.0 | 773.5 / 820.9 |
| Warm automatic run | 100 | 31.3 / 53.7 | 29.6 / 57.3 | 30.6 / 56.6 |
| Warm manual run | 100 | 19.1 / 31.6 | 18.1 / 30.3 | 18.4 / 32.0 |
| First package import | 5 | 235.0 / 241.4 | 243.5 / 248.0 | 242.0 / 244.2 |
| Package restore | 10 | 190.7 / 197.6 | 194.3 / 201.8 | 194.9 / 202.9 |

The single slot stayed opt-in. In five paired sessions its warm automatic and manual p95 times were 255.8 and 268.5 ms. Per-panel workers took 56.6 and 32.0 ms at p95. Both modes released all compiler session handles.

Cold editor transfer fell from 30,289.2 to 30,281.7 KiB including HTTP
headers. The earlier editor and Studio rebuilds reproduced the packaged
Wasm hashes. The temporary homepage build had a different asset fingerprint
from the packaged site. Cold homepage transfer was 2,644.8 KiB in both
Signals builds. With six sessions p95 startup is the slowest observation.
The editor median improved while p95 increased. Cold recent links were
slower at both percentiles. These results do not establish a startup win.

Use the [integration commands](../README.md#reproduce), with the following
environment variable for both comparisons. The editor runner rebuilds the
earlier Signals pages and editor module. The worker runner holds the
editor Wasm and notebook compiler fixed across all JavaScript versions.

```sh
export ROCLET_COMPARE_PREVIOUS=812f2b90e8951bf89bf3f22a7546f8851bb4f112
node tools/compare-editor.mjs 6
node tools/compare-compiler-service.mjs 5 20
```

The previous concerns about homepage readiness, native memory and Plume
chart latency remain open. Manual Safari, physical mobile IME, assistive
technology and independent review are still outstanding.
