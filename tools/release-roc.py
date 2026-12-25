"""Build the Roc form of the server: a platform bundle, and an app bundle that uses it.

The platform is tools/serve.zig as a host library for each Roc target. The app is
server/main.roc with the website from the same verified commit. `roc build` turns
the app into the `roclet` executable. Both files have the names that Roc expects
in a release: <hash>.tar.zst, with a prefix for the platform.
"""
import argparse
from contextlib import contextmanager
import functools
import http.server
import io
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import threading
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / 'server'
TARGETS = {
    'x64musl': ('x86_64-linux-musl', ['-fPIE']),
    'arm64musl': ('aarch64-linux-musl', ['-fPIE']),
    'x64mac': ('x86_64-macos', ['-lc']),
    'arm64mac': ('aarch64-macos', ['-lc']),
    'x64win': ('x86_64-windows', []),
}
PATH_PLATFORM = 'platform "./platform/main.roc"'


def build_host(zig='zig'):
    """Write the link inputs that server/platform/main.roc names."""
    commands = []
    for name, (target, flags) in TARGETS.items():
        directory = SERVER / 'platform/targets' / name
        directory.mkdir(parents=True, exist_ok=True)
        output = directory / ('host.lib' if name == 'x64win' else 'libhost.a')
        commands.append([zig, 'build-lib', str(ROOT / 'tools/roc-host.zig'), '-O', 'ReleaseSmall', '-target', target,
                         '-mcpu=baseline', '-fPIC', *flags, '-fcompiler-rt', f'-femit-bin={output}'])
    for definition in sorted((ROOT / 'tools/windows').glob('*.def')):
        output = SERVER / 'platform/targets/x64win' / f'{definition.stem}.lib'
        commands.append([zig, 'dlltool', '-m', 'i386:x86-64', '-d', str(definition), '-l', str(output)])
    jobs = [(command, subprocess.Popen(command)) for command in commands]
    failed = [command for command, process in jobs if process.wait() != 0]
    if failed:
        raise SystemExit(f'Failed: {failed}')


def write_site(site, output):
    """Repack the website zip as a tar with fixed metadata, so equal sites give equal bundles."""
    with zipfile.ZipFile(site) as source, tarfile.open(output, 'w', format=tarfile.USTAR_FORMAT) as target:
        for name in sorted(source.namelist()):
            if name.endswith('/'):
                continue
            data = source.read(name)
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            target.addfile(entry, io.BytesIO(data))


def bundle(roc, directory, output, prefix=''):
    """Run `roc bundle` on every file of a directory, with main.roc first."""
    files = sorted(str(path.relative_to(directory)) for path in directory.rglob('*') if path.is_file())
    files.sort(key=lambda name: name != 'main.roc')
    with tempfile.TemporaryDirectory(dir=output) as created:
        subprocess.run([roc, 'bundle', *files, '--output-dir', str(Path(created).resolve())], check=True, cwd=directory)
        result, = Path(created).glob('*.tar.zst')
        return Path(shutil.move(result, output / f'{prefix}{result.name}'))


@contextmanager
def local_files(directory):
    """Serve a directory on loopback, the only place where Roc accepts plain HTTP."""
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(directory))
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield f'http://127.0.0.1:{server.server_address[1]}'
        finally:
            server.shutdown()


def package(site, version, output, roc='roc', zig='zig', repository='ageron/roclet'):
    output = Path(output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    build_host(zig)
    write_site(site, SERVER / 'site.tar')
    with tempfile.TemporaryDirectory(dir=output) as staging:
        shutil.copytree(SERVER / 'platform', staging, dirs_exist_ok=True)
        shutil.copy(ROOT / 'LICENSE', staging)
        platform = bundle(roc, Path(staging), output, 'platform-')
    url = f'https://github.com/{repository}/releases/download/server-v{version}/{platform.name}'
    with tempfile.TemporaryDirectory(dir=output) as staging:
        staging = Path(staging)
        source = (SERVER / 'main.roc').read_text(encoding='utf-8')
        if source.count(PATH_PLATFORM) != 1:
            raise ValueError(f'server/main.roc must contain {PATH_PLATFORM} once')
        (staging / 'main.roc').write_text(source.replace(PATH_PLATFORM, f'platform "{url}"'), encoding='utf-8', newline='\n')
        for path in (SERVER / 'site.tar', ROOT / 'LICENSE', ROOT / 'THIRD_PARTY_NOTICES.md'):
            shutil.copy(path, staging)
        # `roc bundle` loads the platform of the app, which is not published yet. A
        # check against a local copy puts it in Roc's cache, which is keyed by hash.
        with local_files(output) as local:
            subprocess.run([roc, 'check', 'main.roc', '--replace-dep', url, f'{local}/{platform.name}'], check=True, cwd=staging)
        app = bundle(roc, staging, output)
    return platform, app


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ('site', 'version', 'output'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--roc', default='roc')
    parser.add_argument('--zig', default='zig')
    args = parser.parse_args()
    for path in package(args.site, args.version, args.output, args.roc, args.zig):
        print(path)
