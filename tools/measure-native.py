"""Measure fresh native bridge processes on the numeric-output PR fixture."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


def measure(executable, cells, folder):
    source = "".join(f"# %%\nout_{i} = {i}\n" for i in range(1, cells + 1))
    request = folder / "request.json"
    request.write_text(json.dumps(dict(operation="document", action="evaluate",
                                       format="roc", source=source)), encoding="utf8")
    with tempfile.TemporaryFile() as response:
        start = time.perf_counter_ns()
        with subprocess.Popen([executable, "--bridge", request], stdout=response) as process:
            _, status, usage = os.wait4(process.pid, 0)
            elapsed = time.perf_counter_ns() - start
            process.returncode = os.waitstatus_to_exitcode(status)
            if process.returncode:
                raise RuntimeError(f"Bridge exited with {process.returncode}")
        size = response.tell()
        response.seek(0)
        result = json.load(response)
    expected = [(f"out_{i}", f"{i}.0") for i in range(1, cells + 1)]
    if result["status"] != "ok" or [
        (v["root"], v["text"]) for v in result["evaluation"]["values"]
    ] != expected:
        raise ValueError("Wrong native outputs or root order")
    return dict(cells=cells, wall_ns=elapsed, response_bytes=size,
                peak_rss_bytes=usage.ru_maxrss * (1 if sys.platform == "darwin" else 1024))


if __name__ == "__main__":
    if sys.platform not in {"linux", "darwin"}:
        sys.exit("Peak RSS units are supported on Linux and macOS")
    binary = Path("zig-out/bin/roclet-native")
    manifest = json.loads(Path("artifacts/manifest.json").read_text())
    with binary.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if digest != manifest["artifacts"]["roclet-native"]["sha256"]:
        sys.exit("Build the matching native binary and manifest first")
    sizes = [10, 30, 60]
    with tempfile.TemporaryDirectory() as tmp:
        samples = [measure(binary, count, Path(tmp))
                   for i in range(16) for count in (sizes if i % 2 else sizes[::-1])]
    print(json.dumps(dict(compiler=digest, optimize=manifest["nativeOptimize"],
                          platform=sys.platform, warmup=samples[:3], samples=samples[3:]), indent=2))
