"""Scan the source snapshot or every regular member of the five full packages and Android APK.
Never print secrets, file contents or arbitrary paths in public build logs.
"""
from pathlib import Path
import re
import sys
import tarfile
import zipfile

BLOCKED = {'.env', '.ssh', '.dws', '.hapi', '.shapi', '.npmrc', '.git', '.github',
           '.codex', '.claude', '.gnupg', '.gitleaksignore', '.gitleaks.toml', 'credentials.json', 'id_rsa', 'id_ed25519'}
RULES = {
    'DingTalk webhook': rb'(?:oapi|api)\.dingtalk\.com/[^\s"\']{0,180}access_token=[A-Za-z0-9_-]{16,}',
    'DingTalk identifier': rb'\bding[a-z0-9]{14,40}\b',
    'embedded account': rb'''(?i)\b(?:corpId|appKey|appSecret|unionId|staffId|robotCode|organizationId|accessToken|refreshToken|clientSecret)["']?\s*[:=]\s*["'][a-z0-9_./+=-]{12,}["']''',
    'private key': rb'-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----',
    'access key': rb'(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{70,}|sk-[A-Za-z0-9_-]{40,}|AKIA[A-Z0-9]{16}|LTAI[A-Za-z0-9]{16,})',
    'private configuration': rb'/Users/[^/\s]+/(?:IdeaProjects|\.(?:agents|codex|ssh|config/dws|dws|hapi|shapi))/',
    'deployment URL': rb'https?://(?:hapi|shapi)\.(?!(?:example(?:\.com)?|local|test|invalid|localhost)\b)[a-z0-9-]+\.[a-z]{2,}',
}
PATTERNS = {label: re.compile(pattern) for label, pattern in RULES.items()}


def check(path, data):
    if BLOCKED.intersection(path.parts) or path.name.startswith('.env.') or path.suffix in {
        '.db', '.sqlite', '.sqlite3', '.log', '.pem', '.p12', '.pfx', '.key', '.jsonl', '.jks', '.keystore'
    }:
        sys.exit('Unexpected private file type')
    for label, pattern in PATTERNS.items():
        if pattern.search(data):
            sys.exit(f'Privacy check failed: {label} (value withheld)')


def apk(path):
    required = {'AndroidManifest.xml', 'classes.dex', 'resources.arsc', 'assets/download.js'}
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if len(names) != len(set(names)) or not required.issubset(names):
            sys.exit('Missing or duplicate Android entry')
        for name in names:
            if name not in required and not re.fullmatch(
                    r'res/drawable-xxxhdpi(?:-v4)?/icon.png|META-INF/(?:MANIFEST.MF|[A-Z0-9_-]{1,8}\.(?:SF|RSA|EC))', name):
                sys.exit('Unexpected APK entry')
            check(Path(name), z.read(name))
    print('Verified Android package contents')


def archive(path):
    count = 0
    files = set()
    if path.suffix == '.zip':
        with zipfile.ZipFile(path) as z:
            for member in z.infolist():
                if not member.is_dir():
                    check(Path(member.filename), z.read(member))
                    files.add(member.filename)
                    count += 1
    else:
        with tarfile.open(path) as t:
            for member in t:
                if member.isdir():
                    continue
                if not member.isfile():
                    sys.exit('Non-regular archive member')
                check(Path(member.name), t.extractfile(member).read())
                files.add(member.name)
                count += 1
    exe = 'shapi.exe' if path.suffix == '.zip' else 'shapi'
    if f'shapi-full/{exe}' not in files or len(files) != count:
        sys.exit('Missing executable or duplicate file')
    print(f'{path.name}: checked {count} files')


root = Path(sys.argv[1])
if not root.is_dir() or root.is_symlink():
    sys.exit('Expected a standalone directory')
if sys.argv[2:] == ['--apk']:
    files = list(root.glob('*.apk'))
    if len(files) != 1 or files[0].name not in ('shapi-android.apk', 'shapi-android-test.apk'):
        sys.exit('Expected exactly one signed APK')
    apk(files[0])
elif sys.argv[2:] != ['--archives']:
    count = 0
    for item in root.rglob('*'):
        if item.is_symlink():
            sys.exit('Symlinks not permitted')
        if item.is_file():
            check(item.relative_to(root), item.read_bytes())
            count += 1
    if not count:
        sys.exit('Empty source snapshot')
    print(f'Checked {count} source files')
else:
    if (root / 'shapi-android.apk').exists():
        apk(root / 'shapi-android.apk')
    for target in ('linux-arm64', 'linux-x64', 'macos-arm64', 'macos-x64', 'windows-x64'):
        suffix = 'zip' if target == 'windows-x64' else 'tar.gz'
        archive(root / f'shapi-full-{target}.{suffix}')
