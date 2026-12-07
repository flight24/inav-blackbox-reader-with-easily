"""Offline repository portability and local-asset checks."""
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit

root = Path(__file__).resolve().parent.parent
errors = []
excluded = {'.git', '.build', 'dist', '.venv', '__pycache__', 'node_modules'}
for path in root.rglob('*'):
    if not path.is_file() or any(part in excluded for part in path.relative_to(root).parts):
        continue
    if path.suffix.lower() not in {'.html', '.js', '.py', '.css', '.cs', '.md', '.json', '.yml', '.txt'}:
        continue
    if path.name == 'DEMO_LOG.TXT':
        continue
    try:
        text = path.read_text(encoding='utf-8-sig')
    except UnicodeError:
        errors.append(f'Not UTF-8: {path.relative_to(root)}')
        continue
    if re.search(r'(?i)(?:[\s\"\x27(]|^)(?:[a-z]:[\\/]|file:/{3}|/Users/|/home/)\w', text):
        errors.append(f'Absolute machine path: {path.relative_to(root)}')
    if path.suffix == '.html':
        for url in re.findall(r'(?:src|href)=[\"\x27]([^\"\x27]+)', text):
            parsed = urlsplit(url)
            if parsed.scheme or parsed.netloc or not parsed.path or parsed.path.startswith('#'):
                continue
            if not (path.parent / unquote(parsed.path)).exists():
                errors.append(f'Missing resource {url}: {path.relative_to(root)}')
if errors:
    print('\n'.join(errors))
    sys.exit(1)
print('PASS: UTF-8, relative HTML assets, no hard-coded local machine paths')
