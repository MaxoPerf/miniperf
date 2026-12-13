"""Verify the reference advertised to readers and agents after a site build."""
from pathlib import Path
import subprocess, sys
from html.parser import HTMLParser

class Catalog(HTMLParser):
    def __init__(self):
        super().__init__()
        self.entries = []
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'a' and 'data-source' in attrs:
            self.entries.append((attrs['data-source'], attrs['href']))

site = Path(sys.argv[1])
expected = subprocess.check_output(['git', 'ls-files', 'docs', 'examples', 'agent-skill', 'packages/sdk/README.md'], text=True).splitlines()
catalog = Catalog()
catalog.feed((site/'library/index.html').read_text())
assert sorted(name for name, _ in catalog.entries) == expected
assert len(set(path for _, path in catalog.entries)) == len(expected)
guide = (site/'docs.html').read_text()
agents = (site/'llms.txt').read_text()
for name, path in catalog.entries:
    assert (site/'library'/path).is_file(), name
    assert 'library/'+path in agents, name
    assert 'library/'+path in guide, name
print(f'Verified {len(expected)} references in the static library, docs search and agent index.')
