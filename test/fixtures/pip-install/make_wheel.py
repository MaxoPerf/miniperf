"""Build a deterministic pure-Python wheel using only the standard library."""
import base64
import hashlib
from pathlib import Path
import sys
import zipfile

wheelhouse, version = Path(sys.argv[1]), sys.argv[2]
wheelhouse.mkdir(exist_ok=True, parents=True)
name = 'miniperf_pip_fixture'
info = f'{name}-{version}.dist-info'
files = {
    name + '.py': f'VERSION = {version!r}\n',
    info + '/METADATA': f'Metadata-Version: 2.1\nName: miniperf-pip-fixture\nVersion: {version}\n',
    info + '/WHEEL': 'Wheel-Version: 1.0\nGenerator: fixture\nRoot-Is-Purelib: true\nTag: py3-none-any\n',
}
records = []
for filename, content in files.items():
    digest = base64.urlsafe_b64encode(hashlib.sha256(content.encode()).digest()).decode().rstrip('=')
    records.append(f'{filename},sha256={digest},{len(content.encode())}')
files[info + '/RECORD'] = '\n'.join([*records, info + '/RECORD,,', ''])
with zipfile.ZipFile(wheelhouse / f'{name}-{version}-py3-none-any.whl', 'w') as archive:
    for filename, content in files.items():
        archive.writestr(zipfile.ZipInfo(filename, (2020, 1, 1, 0, 0, 0)), content)
