"""Verify the reference advertised to readers and agents after a site build."""
from pathlib import Path
import json,subprocess,sys,zipfile
from urllib.parse import unquote,urlsplit
from html.parser import HTMLParser

class Page(HTMLParser):
    def __init__(self,path):
        super().__init__()
        self.languages=[]
        self.motion=[]
        self.tokens=0
        self.entries=[]
        self.ids=set()
        self.links=[]
        self.feed(path.read_text())
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if tag=='pre':self.languages.append(attrs.get('data-language'))
        if tag=='span' and attrs.get('class','').startswith('syn-'):self.tokens+=1
        if 'data-motion' in attrs:self.motion.append(attrs['data-motion'])
        if 'id' in attrs:self.ids.add(attrs['id'])
        if tag=='a' and 'data-source' in attrs:self.entries.append((attrs['data-source'],attrs['href']))
        for key in ('href','src'):
            if key in attrs:self.links.append(attrs[key])

site=Path(sys.argv[1]).resolve()
expected={f for f in subprocess.check_output(['git','ls-files','docs','examples','agent-skill','packages/sdk/README.md'],text=True).splitlines() if not f.endswith(('.lock.yaml','docs/learning-paths.json','docs/api-browser-parity.json')) and not f.startswith('docs/evidence/')}
pages={f:Page(f) for f in site.rglob('*.html')}
catalog=pages[site/'library/index.html'].entries
assert expected<={name for name,_ in catalog},expected-{name for name,_ in catalog}
assert len(set(path for _,path in catalog))==len(catalog)
agents=(site/'llms.txt').read_text()
search=json.loads((site/'assets/search.json').read_text())
assert {entry['href'] for entry in search}=={str((site/'library'/file).resolve().relative_to(site)) for _,file in catalog}
with zipfile.ZipFile(site/'assets/miniperf-examples.zip') as archive:
    for name,file in catalog:
        path=(site/'library'/file).resolve()
        assert path in pages,name
        assert 'library/'+path.name in agents,name
        assert path.with_suffix('.md').is_file(),name
        if name.endswith(('.yaml','.yml')):
            assert archive.read(name)==Path(name).read_bytes()==path.with_suffix('.txt').read_bytes(),name
            assert 'data-motion=' in path.read_text(),name
for page in site.glob('library/guide-*.md'):
    text=page.read_text().lower()
    for stale in ('preview cli','preview archive','miniperf preview','install the preview','maxoperf-miniperf-0.1.1.tgz'):
        assert stale not in text,(page,stale)
assert (site/'library/reference.html').is_file()
# The replay clip belongs to step 3, not to the hero commands that also pass --frozen.
start=(site/'library/guide-start.html').read_text()
step3=start.index('Compile, inspect and replay</h2>')
assert step3<start.index('data-motion="../assets/tours/replay-project"')<start.index('Read the project</h2>')<start.index('Run what the recording shows</h2>')
terminal=(site/'library/docs-terminal.md').read_text()
for name in ('terminal-explain.png','terminal-applied.png','terminal-results.gif','terminal-control.gif'):
    assert f'](../assets/tours/{name})' in terminal and (site/'assets/tours'/name).is_file()
for path,page in pages.items():
    if path.parent!=site/'library':continue
    assert all(page.languages) and page.tokens>=len(page.languages),path
    if path.name.startswith(('guide-','topic-','ref-')) or path.name.endswith(('-yaml.html','-yml.html')):
        assert page.motion and '<article><figure>' not in path.read_text(),path
    for base in page.motion:
        for ext in ('.gif','.png'):
            assert (path.parent/(base+ext)).is_file(),(path,base)
captures=json.loads(Path('site/captures.json').read_text())
shown={Path(name).name for page in pages.values() for name in page.motion}
sys.path.insert(0,'site')
from check_hero import hero_problems
assert not hero_problems(captures['hero'],Path('site/assets/tours')),hero_problems(captures['hero'],Path('site/assets/tours'))
assert 'hero' not in shown
assert shown==set(captures)-{'compile','hero'},shown.symmetric_difference(set(captures)-{'compile','hero'})
for path,page in pages.items():
    if path.name.startswith('ref-executor-'):
        engine=path.stem.removeprefix('ref-executor-')
        assert len(page.motion)==1 and engine+'.yaml' in captures[Path(page.motion[0]).name]['command'],path
    if path.name.startswith('ref-cli-'):
        command=path.stem.removeprefix('ref-cli-').replace('-',' ',1)
        if command!='plan compile-run':
            assert any('miniperf '+command in captures[Path(name).name]['command'] for name in page.motion),path
print('Verified',len(captures),'recordings and reference command associations')
print('Highlighted',sum(len(p.languages) for p in pages.values()),'code blocks')
errors=set()
for path,page in pages.items():
    for href in page.links:
        url=urlsplit(href)
        if url.scheme or url.netloc:continue
        dest=(path.parent/unquote(url.path)).resolve() if url.path else path
        if dest.is_dir():dest/='index.html'
        if not dest.is_file() or not dest.is_relative_to(site):
            errors.add((path.name,href))
        elif url.fragment and dest in pages and unquote(url.fragment) not in pages[dest].ids:
            errors.add((path.name,href))
for path,href in sorted(errors):print(path,'→',href)
assert not errors,len(errors)
print(f'Verified {len(catalog)} entries, {len(pages)} HTML pages, example downloads, search and Markdown.')
