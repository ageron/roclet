"""Smoke-test the actual extracted release, from an unrelated working directory."""
from pathlib import Path
import socket
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
import shutil


def check(archive):
    with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as cwd:
        shutil.unpack_archive(str(Path(archive).resolve()), tmp)
        root = Path(tmp) / 'roclet'
        executable = root / ('roclet.exe' if sys.platform == 'win32' else 'roclet')
        subprocess.run([str(executable), '--help'], check=True, cwd=cwd, capture_output=True)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        with tempfile.TemporaryFile() as log:
            process = subprocess.Popen([str(executable), 'serve', '--no-browser', '--port', str(port)], cwd=cwd,
                                       stdout=log, stderr=log)
            try:
                deadline = time.monotonic() + 20
                while True:
                    try:
                        log.seek(0)
                        match = re.search(rb'\?token=([a-f0-9]{64})', log.read())
                        if not match:
                            raise OSError('Waiting for startup URL')
                        headers = {'X-Roclet-Token': match[1].decode()}
                        request = urllib.request.Request(f'http://127.0.0.1:{port}/', headers=headers)
                        with urllib.request.urlopen(request, timeout=1) as response:
                            assert response.read() == (root / 'index.html').read_bytes()
                        break
                    except OSError:
                        if process.poll() is not None or time.monotonic() >= deadline:
                            log.seek(0)
                            raise RuntimeError(log.read().decode(errors='replace'))
                        time.sleep(.1)
                for path in (
                    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'install.sh', 'install.ps1',
                    'web/signals.mjs', 'web/files/open-notebook.mjs',
                    'web/install.html', 'web/guide.mjs', 'web/guide.wasm',
                    'web/formats.html', 'web/formats.mjs', 'web/playground.wasm',
                    'web/edit.html', 'web/edit.mjs', 'web/ports/toolbar-ports.mjs', 'web/studio.wasm',
                    'web/ports/roc.mjs', 'web/editor.wasm',
                    'artifacts/manifest.json', 'artifacts/roclet.wasm', 'artifacts/display.json',
                ):
                    request = urllib.request.Request(f'http://127.0.0.1:{port}/{path}', headers=headers)
                    with urllib.request.urlopen(request, timeout=10) as response:
                        assert response.read() == (root / path).read_bytes(), path
                landing = (root / 'index.html').read_text(encoding='utf-8')
                assert 'data-roc-frame' in landing
                wasm = re.search(r'assets/([a-f0-9]{16})/app\.wasm\?roc-build=([a-f0-9]{16})', landing)
                assert wasm and wasm[1] == wasm[2]
                runtime = (root / 'web/signals.mjs').read_text(encoding='utf-8')
                assert f'../assets/{wasm[1]}/runtime.mjs' in runtime
                guide = (root / 'web/install.html').read_text(encoding='utf-8')
                assert 'data-roc-frame' in guide and re.search(r'guide\.wasm\?roc-build=[a-f0-9]{16}', guide)
                for name in ('app.wasm', 'environment.mjs', 'file-service.mjs', 'handoffs.mjs', 'runtime.mjs', 'startup.mjs', 'worker.mjs'):
                    path = f'assets/{wasm[1]}/{name}'
                    request = urllib.request.Request(f'http://127.0.0.1:{port}/{path}', headers=headers)
                    with urllib.request.urlopen(request, timeout=10) as response:
                        assert response.read() == (root / path).read_bytes(), path
                print('Extracted server release serves all required assets.')
            finally:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


if __name__ == '__main__':
    check(sys.argv[1])
