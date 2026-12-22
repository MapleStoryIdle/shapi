"""Run the packaged executable, isolated from any installed SHAPI instance."""
from pathlib import Path
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

target = sys.argv[1]
arch = {'x86_64': 'x64', 'amd64': 'x64', 'aarch64': 'arm64', 'arm64': 'arm64'}
system = {'darwin': 'macos', 'win32': 'windows', 'linux': 'linux'}[sys.platform]
if target != f'{system}-{arch[platform.machine().lower()]}':
    sys.exit('Unexpected runner architecture')
suffix = 'zip' if system == 'windows' else 'tar.gz'
package = Path('packages') / f'shapi-full-{target}.{suffix}'
checksums = {name: digest for digest, name in
             (line.split() for line in Path('packages/SHA256SUMS').read_text().splitlines())}
if hashlib.sha256(package.read_bytes()).hexdigest() != checksums[package.name]:
    sys.exit('Checksum mismatch')

with tempfile.TemporaryDirectory() as tmp:
    shutil.unpack_archive(package, tmp)
    root = Path(tmp) / 'shapi-full'
    for file in ('README.md', 'docs/guide/first-run.md', 'docs/guide/using-shapi.md',
                 'LICENSE', 'NOTICE', 'cli/NOTICE', 'cli/LICENSE', 'licenses/tunwg-LICENSE',
                 'licenses/ripgrep-LICENSE', 'licenses/difftastic-LICENSE'):
        if not (root / file).is_file():
            sys.exit(f'Missing package file: {file}')
    exe = root / ('shapi.exe' if system == 'windows' else 'shapi')
    url = 'http://127.0.0.1:3006'
    env = dict(os.environ, HAPI_HOME=str(Path(tmp) / 'home'), HAPI_PUBLIC_URL=url,
               HAPI_REGISTRATION_MODE='open')
    version = os.environ['TAG'].split('-r')[0].removeprefix('full-v')
    if system == 'linux':
        # Check the payload itself, then run the public entry point with the
        # inherited switch that otherwise makes Bun interpret "hub" as a script.
        env.pop('BUN_BE_BUN', None)
        binary = root / 'bin' / 'shapi'
        result = subprocess.check_output([binary, '--version'], env=env, timeout=30, text=True)
        if result.strip() != f'SHAPI version: {version}':
            sys.exit('Linux payload is not the expected SHAPI executable')
        link = Path(tmp) / 'shapi'
        link.symlink_to(exe)
        exe = link
        env['BUN_BE_BUN'] = '1'
    actual = subprocess.check_output([exe, '--version'], env=env, timeout=30, text=True)
    if actual.strip() != f'SHAPI version: {version}':
        sys.exit('Unexpected CLI version')
    print(f'{target}: checksum, extraction and CLI version OK', flush=True)
    with subprocess.Popen([exe, 'hub', '--host', '127.0.0.1', '--port', '3006'], env=env,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as hub:
        try:
            for _ in range(60):
                if hub.poll() is not None:
                    sys.exit(f'Hub exited early: {hub.returncode}')
                try:
                    with urllib.request.urlopen(url + '/health', timeout=2) as response:
                        if json.load(response)['status'] == 'ok':
                            break
                except OSError:
                    pass
                time.sleep(1)
            else:
                sys.exit('Hub startup timeout')
            with urllib.request.urlopen(url, timeout=5) as response:
                if b'id="root"' not in response.read():
                    sys.exit('Missing embedded Web')
            print('Hub health and embedded Web OK')
        finally:
            if hub.poll() is None:
                hub.terminate()
