"""Drive the Signals site and synchronous editor with roc-star as the native host."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
site = root / "site"
output = root / ".toolchain" / "home-oracles"
required_properties = {
    "search-literal",
    "toolbar", "formats-views", "panel-status", "panel-cards", "panel-results", "panel-commands",
    "history", "projects", "files", "refresh",
    "editor-motion", "editor-completion", "editor-text", "editor-shortcuts", "editor-columns",
    "document-history", "document-writes", "notebook-transitions", "workbench-close",
    "cell-selection", "cell-history", "cell-structure", "cell-clipboard", "cell-replies", "cell-lifecycle", "cell-attachments",
    "session-receipts", "session-fairness", "session-events", "session-prompts", "session-packages",
    "snippet-prepare", "snippet-picker", "source-positions",
    "workbench-panels", "workbench-files", "workbench-widgets",
}
required_workloads = {
    "search-Match", "search-Plan",
    "editor-Columns", "document-Typing", "notebook-Trace", "panel-Cards", "panel-Results", "panel-Remove", "panel-Edit",
    "toolbar-Title", "formats-Messages", "editor-Home", "editor-Prefix", "editor-ByteColumn", "cell-Reorder", "cell-Insertion",
    "cell-Attachments", "snippet-Collisions", "source-Positions",
    "session-admission", "session-dispatch", "session-release", "workbench-Inputs", "workbench-Paths",
    "home-Load", "home-Projects", "home-Expand", "home-Collapse", "home-Refresh",
    "home-Remove", "home-Confirm", "home-Fail", "home-LongTitle", "home-LongPath",
    "home-StorageFailure", "home-OpenFailure",
}


def compile_roc(roc, cwd, *args):
    # Same exit convention as Signals.Compiler. Roc reports warnings with 2.
    result = subprocess.run([roc, *args], cwd=cwd)
    if result.returncode != 2:
        result.check_returncode()


def build(roc, fuzz):
    # Roc resolves and verifies the release (including its engine) before we
    # expose its pure modules as a package. Only one platform can supply main.
    compile_roc(roc, site, "check", "main.roc")
    bundle = re.search(r'pf: platform ".*/([A-Za-z0-9]+)\.tar\.zst', (site / "main.roc").read_text())[1]
    cache = Path(os.environ.get("XDG_CACHE_HOME") or os.environ.get("LOCALAPPDATA") or Path.home() / ".cache")
    platform = cache / "roc" / "packages" / bundle
    dependencies = re.search(r'packages (\{.*\})', (platform / "main.roc").read_text())[1]
    engine = re.search(r'engine: "([^"]+)"', dependencies)[1]
    if f'engine: "{engine}"' not in (root / "tests/home/main.roc").read_text():
        raise ValueError("Update the oracle engine pin to match the Signals platform")
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as folder:
        src = Path(folder)
        pf = src / "platform"
        pf.mkdir()
        shutil.copy(platform / "handoff-icon.png", pf)
        for module in platform.glob("*.roc"):
            if module.name != "main.roc":
                shutil.copy(module, pf)
        (pf / "main.roc").write_text(
            "package [Engine, Html, Web, Port, PortJson, ProgramCore, Dom, WebServiceWire] "
            + dependencies + "\n")
        for module in [*site.glob("[A-Z]*.roc"), *(root / "tests/home").glob("*.roc")]:
            shutil.copy(module, src)
        flags = ["--fuzz"] if fuzz else ["--debug"]
        exe = output / ("fuzz" if fuzz else "suite")
        compile_roc(roc, src, "build", "--opt=size", *flags, "main.roc", f"--output={exe}")
        return exe


def verify_growth(report, workloads):
    """Require a judged linear ceiling and bound allocator traffic independently."""
    measured = report["workloads"]
    if report["instrumented"] or len(measured) != len(workloads) or {w["name"] for w in measured} != workloads:
        raise ValueError("Incomplete or instrumented benchmark")
    for workload in measured:
        name = workload["name"]
        limit = workload["max_growth"]
        if limit["declared"] != "Linear" or not limit["judged"] or limit["over"]:
            raise ValueError(f"{name} did not meet its linear ceiling: {limit}")
        cases = workload["cases"]
        sizes = [case["size"] for case in cases]
        if (len(sizes) < 5 or sizes[0] <= 0 or sizes[-1] < 16 * sizes[0]
                or any(a >= b for a, b in zip(sizes, sizes[1:]))
                or any(c["failed"] or not c["in_fit"] or not c["runs"] for c in cases)):
            raise ValueError(f"{name} missing scaling measurements")
        # A copy per row can show in allocation traffic before it dominates
        # time. Compare every point with the smallest case, so small drifts
        # cannot compound. Hardware instruction counters are host-dependent.
        budgets = {"allocs": 120, "alloc_bytes": 120, "peak_live_bytes": 120}
        if report["headline"] == "instructions":
            budgets["instructions"] = 110
        for metric, percent in budgets.items():
            initial = cases[0]["metrics"][metric]["median"]
            for case in cases[1:]:
                cost = case["metrics"][metric]["median"]
                if cost * sizes[0] * 100 > initial * case["size"] * percent:
                    raise ValueError(f"{name} {metric} grew from {initial} to {cost} "
                                     f"at size {case['size']}")


def run(roc, runs):
    if not runs:
        # Exercise local expect blocks in their real application modules
        # before staging the same sources for the native roc-star host.
        for app in ("notebook", "main", "studio-main", "playground", "guide"):
            compile_roc(roc, site, "test", "--opt=dev", f"{app}.roc")
    exe = build(roc, runs > 0)
    inventory = subprocess.check_output([exe, "--list-targets"], text=True).splitlines()
    properties = [line for line in inventory if "\t" not in line]
    workloads = {line.split("\t")[0] for line in inventory if line.endswith("\tbench workload")}
    missing = (required_properties - set(properties)) | (required_workloads - workloads)
    if missing:
        raise ValueError(f"Missing roc-star targets: {sorted(missing)}")
    for name in properties:
        command = [exe, f"--target={name}", "check"]
        if runs:
            command = [exe, f"--target={name}", "run", f"corpus-{name}", f"--runs={runs}"]
        subprocess.run(command, cwd=output, check=True)
    if not runs:
        subprocess.run([exe, "bench", "--fail-on=max-growth,super-linear",
                        "--min-runs=10", "--max-runs=50", "--min-time=0.05",
                        "--time=0.5", "--cpu-time=0.25", f"--source-dir={root / 'tests/home'}",
                        "--output=bench"], cwd=output, check=True)
        verify_growth(json.loads((output / "bench/bench.json").read_text()), workloads)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("roc", type=Path)
    parser.add_argument("--fuzz-runs", type=int, default=0)
    args = parser.parse_args()
    run(args.roc.resolve(), args.fuzz_runs)
