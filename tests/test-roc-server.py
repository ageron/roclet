"""Build the released Roc app and compare it with the plain Zig executable.

usage: test-roc-server.py BUNDLE_DIRECTORY PLAIN_EXECUTABLE SITE_ZIP [ROC]
"""
from concurrent.futures import ThreadPoolExecutor
import http.client
import importlib.util
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import zipfile

SPEC = importlib.util.spec_from_file_location('release_roc', Path(__file__).resolve().parents[1] / 'tools/release-roc.py')
RELEASE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RELEASE)
EXE = '.exe' if sys.platform == 'win32' else ''
# Every case stops before the server listens.
COMMANDS = [
    [], ['--help'], ['-h'], ['serve', '--help'], ['serve-static', '.', '-h'], ['unknown', '--help'],
    ['unknown'], [''], ['notes.roc'], ['serve me'], ['SERVE'], ['--port', '80'], ['run', 'notes.roc'], ['ünïcode ✓'],
    ['serve', '--port'], ['serve', '--port', '0'], ['serve', '--port', '65536'], ['serve', '--port', 'x'],
    ['serve', '--port', '-1'], ['serve', '--port=80'], ['serve', '--unknown'], ['serve', '.', '.'],
    ['serve', '--assets'], ['serve', '--assets', 'missing'], ['serve', '--bind'], ['serve', 'missing'],
    ['serve', 'plain.txt'], ['serve', 'missing ünïcode ✓'], ['serve', '', '--assets', 'missing'],
    ['serve', '--public-url', 'http://a.example'], ['serve', '--public-url', 'https://a.example/path'],
    ['serve', '--public-url', 'https://a.example', '--bind', '0.0.0.0'],
    ['serve', '--assets', 'SITE', '--no-browser', '--bind', 'localhost'],
    ['serve-static', 'missing'], ['serve-static', '.', 'x'], ['serve-static', '.', '--port'],
    ['serve-static', '.', '--port', '0'], ['serve-static', '.', '--bind'], ['serve-static', '.', '--bind', 'x'],
    ['serve-static', '.', '--no-browser'], ['serve-static', '.', '4173', 'extra'],
]
if sys.platform != 'win32':
    COMMANDS += [[b'\xff\xfe'], ['serve', b'missing-\xff'], ['serve', '--port', b'\xff']]


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


class Server:
    def __init__(self, executable, args, cwd):
        self.port = free_port()
        self.log = tempfile.TemporaryFile()
        self.process = subprocess.Popen([str(executable), *args, '--port', str(self.port)], cwd=cwd, stdout=self.log, stderr=self.log)

    def __enter__(self):
        deadline = time.monotonic() + 20
        while True:
            # The URL line, then for a project two more lines.
            text = self.output()
            if b'Roclet: ' in text and (b'token=' not in text or b'Ctrl-C' in text):
                break
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.__exit__()
                raise RuntimeError(text.decode(errors='replace'))
            time.sleep(.02)
        token = re.search(rb'token=([a-f0-9]{64})', text)
        self.token = token[1].decode() if token else ''
        return self

    def __exit__(self, *_):
        self.process.kill()
        self.process.wait()

    def output(self):
        self.log.seek(0)
        return self.log.read()

    def neutral(self, text):
        text = text.replace(f':{self.port}', ':PORT')
        return text.replace(self.token, 'TOKEN') if self.token else text

    def fetch(self, path, method='GET', headers=None, body=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=20)
        try:
            connection.request(method, path, body=body, headers={'X-Roclet-Token': self.token} if headers is None else headers)
            response = connection.getresponse()
            data = response.read()
            if self.token:
                data = data.replace(self.token.encode(), b'TOKEN')
            return response.status, [(name, self.neutral(value)) for name, value in response.getheaders()], data
        finally:
            connection.close()


def compare_commands(roc, plain, cwd, site):
    def run(executable, args):
        done = subprocess.run([str(executable), *args], cwd=cwd, capture_output=True, stdin=subprocess.DEVNULL, timeout=20)
        return done.returncode, done.stdout, done.stderr

    def check(args):
        args = [str(site) if value == 'SITE' else value for value in args]
        expected, actual = run(plain, args), run(roc, args)
        assert actual == expected, f'{args}: expected {expected}, got {actual}'

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(check, COMMANDS))


def compare_servers(first, second, paths):
    def check(request):
        path, options = request
        expected, actual = first.fetch(path, **options), second.fetch(path, **options)
        assert actual == expected, f'{path} {options}: {expected[:2]} != {actual[:2]}'

    requests = [(path, {}) for path in paths]
    # No body: the server does not read it here, and Windows then resets the connection.
    requests += [('/index.html', {'method': 'HEAD'}), ('/index.html', {'method': 'POST', 'body': b''})]
    requests += [('/web/edit.html', {'headers': {}}), ('/web/edit.html', {'headers': {'X-Roclet-Token': '0' * 64}})]
    requests += [('/api/local/config', {}), ('/api/local/files', {'method': 'POST', 'body': b''})]
    if first.token:
        requests += [('/api/local/files', {'method': 'POST', 'body': b'{"action":"list"}'})]
        requests += [('/api/local/files', {'method': 'POST', 'body': b'{"action":"read","path":"note.roc"}'})]
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(check, requests))
    assert first.neutral(first.output().decode()) == second.neutral(second.output().decode())


def build(roc, bundles, folder):
    """Unpack the app bundle and build it, with the platform from a loopback copy."""
    platform, = bundles.glob('platform-*.tar.zst')
    app, = (path for path in bundles.glob('*.tar.zst') if path != platform)
    subprocess.run([roc, 'unbundle', str(app)], check=True, cwd=folder)
    source = folder / app.name.removesuffix('.tar.zst')
    url = re.search(r'platform "(https://[^"]+)"', (source / 'main.roc').read_text(encoding='utf-8'))[1]
    assert url.endswith('/' + platform.name), url
    executable = folder / f'built{EXE}'
    with RELEASE.local_files(bundles) as local:
        subprocess.run([roc, 'build', 'main.roc', f'--output={executable}', '--replace-dep', url, f'{local}/{platform.name}'], check=True, cwd=source)
    return executable


def main(bundles, plain, site, roc='roc'):
    with tempfile.TemporaryDirectory() as temporary:
        folder = Path(temporary).resolve()
        with zipfile.ZipFile(site) as archive:
            archive.extractall(folder / 'site')
        compare(build(roc, Path(bundles).resolve(), folder), plain, folder / 'site')


def compare(roc, plain, site):
    paths = ['/', '/?query=1', '/missing', '/web/missing.mjs', '/web/%2e%2e/LICENSE', '/web//edit.html', '/README.md', '/server/main.roc']
    paths += ['/' + path.relative_to(site).as_posix() for path in sorted(site.rglob('*')) if path.is_file()]
    with tempfile.TemporaryDirectory() as temporary:
        # Each executable is alone in its directory, as after a tool install.
        folder = Path(temporary).resolve()
        copies = []
        for name, source in (('roc', roc), ('plain', plain)):
            (folder / name / 'a/b').mkdir(parents=True)
            copies.append(Path(shutil.copy(source, folder / name / 'a/b' / f'roclet{EXE}')))
        roc, plain = copies
        project = folder / 'project ü'
        project.mkdir()
        (project / 'note.roc').write_text('a = 1')
        (project / 'plain.txt').write_text('text')
        compare_commands(roc, plain, project, site)
        print(f'{len(COMMANDS)} command lines: same exit code, stdout and stderr.')

        project_args = ['serve', '.', '--no-browser']
        with Server(plain, [*project_args, '--assets', str(site)], project) as expected:
            with Server(roc, [*project_args, '--assets', str(site)], project) as actual:
                compare_servers(expected, actual, paths)
        with Server(plain, [*project_args, '--assets', str(site)], project) as expected:
            with Server(roc, project_args, project) as actual:
                compare_servers(expected, actual, paths)
        print(f'serve: same responses to {len(paths)} paths, from --assets and from the bundled site.')
        with Server(plain, ['serve-static', str(site)], project) as expected:
            with Server(roc, ['serve-static', str(site)], project) as actual:
                compare_servers(expected, actual, paths)
        with Server(plain, ['serve-static', str(site)], project) as expected:
            with Server(roc, ['serve-static'], project) as actual:
                compare_servers(expected, actual, paths)
        print('serve-static: same responses, from a directory and from the bundled site.')

        # Website files next to the executable still win over the bundled site.
        (roc.parent / 'web').mkdir()
        (roc.parent / 'web/edit.html').write_bytes(b'beside')
        for args in (project_args, ['serve-static']):
            with Server(roc, args, project) as server:
                assert server.fetch('/web/edit.html')[2] == b'beside'
        print('Files next to the executable are used first.')


if __name__ == '__main__':
    main(*sys.argv[1:])
