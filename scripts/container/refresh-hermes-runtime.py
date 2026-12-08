"""Refresh the bundled Linux tools using the image's Hermes package manager."""

import hashlib
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.request import urlopen


ROOT = Path('/opt/hermes')
STORE = ROOT / 'tools'
NODE = '26.13.1'
PYTHON = '3.14.10+quant2'
PYTHON_ARCHIVE = Path('/python-runtime') / f'cpython-{PYTHON.replace("+", "-")}.tar.gz'
TAR = '8.1.0'
TAR_SHA256 = '025f45c1ad5cffea5a1a45a95d04212848d57f6e1b7ff49440238acb1f77d7ba'
NPM_TAR_PATCH = Path('/tmp/npm-tar8.patch')
NODE_SHA256 = {
    'x64': '5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864',
    'arm64': '89e1853138db51e8b82d3e98ba9c0d3f2956a28e5e55ea1b7e12d25aae92d5dd',
}


def symlink(target: Path, link: Path) -> None:
    if not link.is_symlink():
        raise RuntimeError(f'Expected a Hermes runtime symlink at {link}')
    link.unlink()
    link.symlink_to(target)


def verify_npm() -> None:
    with TemporaryDirectory(prefix='quant-npm-') as work:
        root = Path(work)
        fixture = root / 'fixture'
        fixture.mkdir()
        (fixture / 'package.json').write_text(
            '{"name":"quant-npm-fixture","version":"1.0.0",'
            '"bin":{"quant-npm-fixture":"index.cjs"}}\n'
        )
        (fixture / 'index.cjs').write_text("#!/usr/bin/env node\nconsole.log('npm fixture ready')\n")
        consumer = root / 'consumer'
        consumer.mkdir()
        (consumer / 'package.json').write_text('{"name":"quant-npm-consumer","version":"1.0.0"}\n')
        env = {
            **os.environ,
            'NPM_CONFIG_CACHE': str(root / 'cache'),
            'NPM_CONFIG_OFFLINE': 'true',
            'NPM_CONFIG_AUDIT': 'false',
        }
        subprocess.run(['npm', 'pack', '--ignore-scripts'], cwd=fixture, env=env, check=True)
        subprocess.run([
            'npm', 'install', '--ignore-scripts',
            str(fixture / 'quant-npm-fixture-1.0.0.tgz'),
        ], cwd=consumer, env=env, check=True)
        subprocess.run(['npm', 'ci', '--ignore-scripts'], cwd=consumer, env=env, check=True)
        output = subprocess.check_output(
            ['npm', 'exec', '--', 'quant-npm-fixture'], cwd=consumer, env=env, text=True,
        )
        if output.strip() != 'npm fixture ready':
            raise RuntimeError('npm could not run its locally packed fixture')


def upgrade_npm_tar(npm_root: Path) -> None:
    # Pin the npm release because the upstream tar change requires callers to move to Web Streams.
    npm_version = subprocess.check_output(
        ['/usr/local/bin/npm', '--version'], text=True,
    ).strip()
    if npm_version != '12.2.2':
        raise RuntimeError(f'Expected bundled npm 12.2.2, got {npm_version}')
    with TemporaryDirectory(prefix='quant-npm-tar-') as work:
        archive = Path(work) / 'tar.tgz'
        with urlopen(f'https://registry.npmjs.org/tar/-/tar-{TAR}.tgz', timeout=60) as response:
            archive.write_bytes(response.read())
        if hashlib.sha256(archive.read_bytes()).hexdigest() != TAR_SHA256:
            raise RuntimeError('Unexpected npm tar archive checksum')
        subprocess.run(['git', 'apply', '--whitespace=error', str(NPM_TAR_PATCH)], cwd=npm_root, check=True)
        npm_tar = npm_root / 'node_modules/tar'
        shutil.rmtree(npm_tar)
        npm_tar.mkdir()
        subprocess.run(['tar', '-xzf', str(archive), '--strip-components=1', '-C', str(npm_tar)], check=True)


def install_python(lock) -> None:
    from pm import ensure
    from pm.store import current_target

    with PYTHON_ARCHIVE.open('rb') as archive:
        digest = hashlib.file_digest(archive, 'sha256').hexdigest()
    handler = partial(SimpleHTTPRequestHandler, directory=str(PYTHON_ARCHIVE.parent))
    with ThreadingHTTPServer(('127.0.0.1', 18414), handler) as server:
        # The image build owns this archive. Hermes still verifies the pin and
        # publishes the tool and its installed-state record through its normal installer.
        lock.set_pin('python', PYTHON, {
            current_target(): {
                'url': f'http://127.0.0.1:{server.server_port}/{PYTHON_ARCHIVE.name}',
                'sha256': digest,
            },
        })
        lock.save()
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            ensure('python', explicit=True)
        finally:
            server.shutdown()
            worker.join()


def verify_python_environment(python: Path) -> None:
    from pm._uv import _toolchain
    from pm.build_env import _record_selection
    from pm.lock import Facts
    from pm.paths import facts_path

    selected = Facts(facts_path(), strict=True).get('venv')
    if not selected or not selected.get('extras'):
        raise RuntimeError('The Hermes image has no recorded Python dependency selection')
    toolchain = _toolchain(realize=False)
    if toolchain is None:
        raise RuntimeError('The Hermes image has no verified bundled Python toolchain')

    extras = selected['extras']
    command = [
        toolchain[0], 'sync', '--check', '--frozen', '--offline',
        '--all-packages', '--no-install-project', '--python', python,
    ]
    for extra in extras:
        command.extend(['--extra', extra])

    subprocess.run(command, check=True, env={
        **os.environ,
        'UV_PROJECT_ENVIRONMENT': str(ROOT / '.venv'),
        'UV_CACHE_DIR': str(ROOT / 'uv-cache'),
    })
    # Record the new interpreter pin only after uv has verified every
    # installed dependency against the frozen lock and selected extras.
    _record_selection(ROOT, extras)
    subprocess.run([
        ROOT / '.venv/bin/python', '-c', 'from pm.install import venv_is_current; assert venv_is_current()',
    ], check=True)


def main() -> None:
    os.chdir(ROOT)
    os.environ['HERMES_HOME'] = str(ROOT)
    os.environ['HERMES_RUNTIME_DIR'] = str(STORE)
    sys.path.insert(0, str(ROOT))
    from pm import ensure, installed_package
    from pm.lock import Lockfile
    from scripts.bundles.payload import rehash_tools, seal_pm_runtime

    lock = Lockfile(ROOT / 'pm/lock.json')
    old = {name: installed_package(name).binary.parent.parent for name in ('node', 'python')}
    if any(directory.parent != STORE for directory in old.values()):
        raise RuntimeError('Expected the bundled Node and Python in the Hermes tool store')
    lock.set_pin('node', NODE, {
        f'linux-{arch}': {
            'url': f'https://nodejs.org/dist/v{NODE}/node-v{NODE}-linux-{arch}.tar.xz',
            'sha256': digest,
        }
        for arch, digest in NODE_SHA256.items()
    })
    install_python(lock)

    ensure('node', explicit=True)
    binaries = {name: installed_package(name).binary for name in old}
    for name, binary in binaries.items():
        if binary.parent.parent.parent != STORE:
            raise RuntimeError(f'{name} was installed outside the bundled tool store')

    npm_cli = Path('/usr/local/bin/npm').resolve(strict=True)
    npx_cli = Path('/usr/local/bin/npx').resolve(strict=True)
    upgrade_npm_tar(npm_cli.parents[1])

    node = binaries['node']
    symlink(npm_cli, node.with_name('npm'))
    symlink(npx_cli, node.with_name('npx'))
    shutil.rmtree(node.parent.parent / 'lib/node_modules/npm')
    symlink(node, Path('/usr/local/bin/node'))
    verify_npm()

    python = binaries['python'].resolve(strict=True)
    symlink(python, Path('/usr/local/bin/python3'))
    pm_python = ROOT / 'pm-runtime/bin/python'
    symlink(Path(os.path.relpath(python, pm_python.parent)), pm_python)
    seal_pm_runtime(ROOT, python)
    for environment in (ROOT / '.venv', ROOT / 'pm-runtime'):
        config = environment / 'pyvenv.cfg'
        lines = config.read_text().splitlines()
        config.write_text('\n'.join(
            f'version_info = {PYTHON.split("+")[0]}' if line.startswith('version_info =') else line
            for line in lines
        ) + '\n')
    verify_python_environment(python)

    rehash_tools(ROOT)
    for name, directory in old.items():
        if directory != binaries[name].parent.parent:
            shutil.rmtree(directory)


if __name__ == '__main__':
    main()
