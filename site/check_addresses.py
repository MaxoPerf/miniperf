"""Every library address that the program or a published schema prints has a page, and an anchor, in the built site."""
from pathlib import Path
import re
import sys

root = Path(__file__).resolve().parents[1]
site = Path(sys.argv[1])
addresses = {match for folder, pattern in (('src', '*.ts'), ('schemas', '*.json')) for file in (root / folder).rglob(pattern)
             for match in re.findall(r'https://miniperf\.io/library/([\w./-]*\.(?:html|md)(?:#[\w-]+)?)', file.read_text())}
assert addresses, 'No library address found in src and schemas'
missing = []
for address in sorted(addresses):
    page, _, anchor = address.partition('#')
    file = site / 'library' / page
    if not file.is_file() or anchor and f'id="{anchor}"' not in file.read_text():
        missing.append(address)
assert (site / 'schemas/journey-v1.json').read_bytes() == (root / 'schemas/journey-v1.schema.json').read_bytes(), 'Stale journey schema'
assert not missing, 'No page for https://miniperf.io/library/' + ', '.join(missing)
print(f'{len(addresses)} library addresses in src and schemas have a page')
