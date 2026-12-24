"""Published addresses keep working: every page and anchor that was ever public, and every address the program prints.

`check_addresses.py SITE --write` adds the pages and anchors of a new build to addresses.json. It never removes one.
Without --write, a library page or anchor missing from the record fails.
"""
from html.parser import HTMLParser
from pathlib import Path
import json
import re
import sys

root = Path(__file__).resolve().parents[1]
record = root / 'site/addresses.json'


class Anchors(HTMLParser):
    """IDs that a reader can link to: the ones inside the article, controls aside."""
    def __init__(self, text):
        super().__init__()
        self.article, self.all, self.main = [], set(), 0
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        name = dict(attrs).get('id')
        if tag == 'main':
            self.main = 1
        if name:
            self.all.add(name)
            if self.main and tag not in ('main', 'input', 'button', 'select', 'dialog', 'form', 'output'):
                self.article.append(name)

    def handle_endtag(self, tag):
        if tag == 'main':
            self.main = 0


def check(site, write=False):
    addresses = {match for folder, pattern in (('src', '*.ts'), ('schemas', '*.json')) for file in (root / folder).rglob(pattern)
                 for match in re.findall(r'https://miniperf\.io/library/([\w./-]*\.(?:html|md)(?:#[\w-]+)?)', file.read_text())}
    assert addresses, 'No library address found in src and schemas'
    missing = []
    for address in sorted(addresses):
        page, _, anchor = address.partition('#')
        file = site / 'library' / page
        if not file.is_file() or anchor and f'id="{anchor}"' not in file.read_text():
            missing.append('library/' + address)
    published = json.loads(record.read_text()) if record.is_file() else {}
    for page, anchors in published.items():
        file = site / page
        if not file.is_file():
            missing.append(page)
        elif anchors:
            have = Anchors(file.read_text()).all
            missing += [page + '#' + anchor for anchor in anchors if anchor not in have]
    assert not missing, f'{len(missing)} published addresses are gone. Add them to "moved" or "splits" in site/navigation.json:\n' + '\n'.join(missing)
    assert (site / 'schemas/journey-v1.json').read_bytes() == (root / 'schemas/journey-v1.schema.json').read_bytes(), 'Stale journey schema'
    # A page that nobody recorded could be removed later without a failure. Release pages are written by the release itself.
    new = [page + '#' + anchor for file in sorted((site / 'library').glob('*.html')) for page in ['library/' + file.name]
           for anchor in ['', *Anchors(file.read_text()).article] if page not in published or anchor and anchor not in published[page]]
    assert write or not new, f'{len(new)} addresses are not recorded. Run site/check_addresses.py SITE --write and commit site/addresses.json:\n' + '\n'.join(new[:20])
    if write:
        for file in sorted(p for p in site.rglob('*') if p.is_file()):
            ids = Anchors(file.read_text()).article if file.suffix == '.html' else []
            page = file.relative_to(site).as_posix()
            published[page] = sorted({*published.get(page, []), *ids})
        record.write_text('{\n' + ',\n'.join(json.dumps(k) + ': ' + json.dumps(v, ensure_ascii=False) for k, v in sorted(published.items())) + '\n}\n')
    print(f'{len(addresses)} addresses in src and schemas and {len(published)} published files with {sum(map(len, published.values()))} anchors still resolve')


if __name__ == '__main__':
    check(Path(sys.argv[1]), '--write' in sys.argv[2:])
