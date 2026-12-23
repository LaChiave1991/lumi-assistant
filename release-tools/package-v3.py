"""Build a clean, checksummed V3 release without modifying existing releases."""
import hashlib
import json
import os
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
filename = sys.argv[1] if len(sys.argv) > 1 else 'lumi助手_V5.0.zip'
assert Path(filename).name == filename and filename.lower().endswith('.zip'), 'Use a ZIP filename, not a path'
target = root.parent / filename
if target.exists():
    raise SystemExit(f'Existing release is preserved: {target}')

files = []
for directory in ['assets', 'lib', 'ui', 'runtimes', 'tests', 'docs', 'release-tools']:
    files.extend(p for p in (root / directory).rglob('*') if p.is_file() and '__pycache__' not in p.parts)
files.extend(root / 'host' / name for name in ['Program.cs', 'QueueBridge.cs', 'TaskLifecyclePolicy.cs', 'JsonStateStore.cs', 'Lumi.V5.0.csproj'])
files.extend(p for p in root.iterdir() if p.is_file() and (
    p.suffix.lower() in ['.js', '.cjs', '.ps1', '.dll']
    or p.name in ['lumi助手_V5.0.exe', 'lumi助手_V5.0.deps.json', 'lumi助手_V5.0.runtimeconfig.json', 'README_V5.0.md', 'VERSION']))
files = sorted(set(files))
assert (root / 'lumi助手_V5.0.exe') in files
assert all(p.is_file() for p in files)
manifest = {'version': '5.0', 'files': [
    {'path': p.relative_to(root).as_posix(), 'size': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
    for p in files]}
(root / 'release-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
files.append(root / 'release-manifest.json')
private_key = ''
try:
    config = Path(os.environ['APPDATA']) / 'QianwenWebViewV2' / 'config.json'
    private_key = json.loads(config.read_text(encoding='utf-8-sig')).get('aiApiKey', '')
except (KeyError, OSError, ValueError):
    pass
for p in files:
    if len(private_key) >= 16:
        assert private_key.encode() not in p.read_bytes(), f'Private key in release: {p.name}'
with zipfile.ZipFile(target, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
    for p in files:
        archive.write(p, root.name + '/' + p.relative_to(root).as_posix())
with zipfile.ZipFile(target) as archive:
    assert archive.testzip() is None
    names = archive.namelist()
    assert not any('/verification/' in n or '.WebView2/' in n or '/obj/' in n or '/bin/' in n or '.lumi-state' in n for n in names)
    for item in manifest['files']:
        data = archive.read(root.name + '/' + item['path'])
        assert hashlib.sha256(data).hexdigest() == item['sha256']
digest = hashlib.sha256(target.read_bytes()).hexdigest()
target.with_suffix('.zip.sha256').write_text(f'{digest}  {target.name}\n', encoding='utf-8')
print(json.dumps({'zip': str(target), 'files': len(files), 'bytes': target.stat().st_size, 'sha256': digest, 'verified': True}, ensure_ascii=False))
