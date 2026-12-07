"""Reproducible layout Windows x64 portable build; run with Python 3.11+."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent.parent
ELECTRON_VERSION = '45.6.1'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def download(url, target):
    partial = target.with_suffix(target.suffix + '.part')
    with urllib.request.urlopen(url, timeout=120) as response, partial.open('wb') as output:
        shutil.copyfileobj(response, output)
    partial.replace(target)


def find_compiler(override):
    if override:
        path = Path(override).expanduser().resolve()
        if path.is_file():
            return path
        raise FileNotFoundError('Compiler not found: ' + str(path))
    windows = Path(os.environ.get('WINDIR', os.environ.get('SystemRoot', '')))
    for framework in ['Framework64', 'Framework']:
        candidate = windows / 'Microsoft.NET' / framework / 'v4.0.30319' / 'csc.exe'
        if candidate.is_file():
            return candidate
    raise RuntimeError('Install .NET Framework 4.x developer tools, or supply --csc PATH.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, default=ROOT / '.build')
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'dist')
    parser.add_argument('--csc', help='Optional path to .NET Framework csc.exe')
    parser.add_argument('--electron-cache', type=Path, help='Directory containing the Electron ZIP and SHASUMS256.txt')
    args = parser.parse_args()
    if os.name != 'nt':
        parser.error('Building the Windows EXE requires Windows; the web app works on other platforms.')
    compiler = find_compiler(args.csc)
    work = args.work_dir.expanduser().resolve()
    output_dir = args.output_dir.expanduser().resolve()
    cache = (args.electron_cache or work / 'downloads').expanduser().resolve()
    for directory in [work, output_dir, cache]:
        directory.mkdir(parents=True, exist_ok=True)
    subprocess.run([sys.executable, str(ROOT / 'desktop' / 'make_icon.py')], check=True)
    name = f'electron-v{ELECTRON_VERSION}-win32-x64.zip'
    base = f'https://github.com/electron/electron/releases/download/v{ELECTRON_VERSION}/'
    archive, checksums = cache / name, cache / 'SHASUMS256.txt'
    if not checksums.exists():
        download(base + 'SHASUMS256.txt', checksums)
    if not archive.exists():
        print('Downloading Electron ' + ELECTRON_VERSION, flush=True)
        download(base + name, archive)
    expected = next(line.split()[0] for line in checksums.read_text().splitlines()
                    if line.split()[-1].lstrip('*') == name)
    if digest(archive) != expected:
        raise RuntimeError('Electron checksum mismatch. Delete the cached ZIP and retry.')
    # Fresh staging directory: never reuse stale application files from older builds.
    import tempfile
    with tempfile.TemporaryDirectory(prefix='stage-', dir=work) as stage:
        runtime = Path(stage) / 'runtime'
        with zipfile.ZipFile(archive) as z:
            z.extractall(runtime)
        (runtime / 'electron.exe').rename(runtime / 'INAVBlackboxReader.exe')
        app = runtime / 'resources' / 'app'
        app.mkdir(parents=True)
        for filename in ['index.html', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']:
            shutil.copy2(ROOT / filename, app / filename)
        for folder in ['assets', 'css', 'js']:
            shutil.copytree(ROOT / folder, app / folder)
        for filename in ['main.js', 'package.json']:
            shutil.copy2(ROOT / 'desktop' / filename, app / filename)
        payload = Path(stage) / 'payload.zip'
        print('Compressing embedded browser and application', flush=True)
        with zipfile.ZipFile(payload, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            for file in sorted(runtime.rglob('*')):
                if file.is_file():
                    z.write(file, file.relative_to(runtime))
        # Payload identity prevents old extracted files masking a new build.
        build_id = digest(payload)[:16]
        source = (ROOT / 'desktop' / 'Launcher.cs').read_text(encoding='utf-8')
        source = source.replace('__BUILD_ID__', build_id)
        launcher = Path(stage) / 'Launcher.cs'
        launcher.write_text(source, encoding='utf-8-sig')
        output = output_dir / 'INAV-Blackbox-Reader-Portable-x64.exe'
        subprocess.run([str(compiler), '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
                        '/win32icon:' + str(ROOT / 'assets' / 'app-icon.ico'),
                        '/reference:System.IO.Compression.dll', '/reference:System.Windows.Forms.dll',
                        '/resource:' + str(payload) + ',payload.zip', '/out:' + str(output),
                        str(launcher)], check=True)
    sha256 = digest(output)
    (output_dir / (output.name + '.sha256')).write_text(sha256 + '  ' + output.name + '\n', encoding='ascii')
    print(json.dumps({'file': str(output), 'bytes': output.stat().st_size, 'sha256': sha256}), flush=True)


if __name__ == '__main__':
    main()
