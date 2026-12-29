import html
"""Verify the reference advertised to readers and agents after a site build."""
from pathlib import Path
import json,re,subprocess,sys,zipfile
from urllib.parse import unquote,urlsplit
from html import escape,unescape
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
        self.headings=set()
        self.canonicals=[]
        self.text=[]
        self.moved=False
        self.feed(path.read_text())
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if tag=='html':self.moved='data-moved' in attrs
        if tag=='pre':self.languages.append(attrs.get('data-language'))
        if tag=='span' and attrs.get('class','').startswith('syn-'):self.tokens+=1
        if 'data-capture' in attrs:self.text.append(attrs['data-capture'])
        if 'data-motion' in attrs:
            assert attrs.get('alt','').strip(),attrs
            self.motion.append(attrs['data-motion'])
        if tag in ('h2','h3','h4') and 'id' in attrs:self.headings.add(attrs['id'])
        if attrs.get('rel')=='canonical':self.canonicals.append(attrs['href'])
        if 'id' in attrs:self.ids.add(attrs['id'])
        if tag=='a' and 'data-source' in attrs:self.entries.append((attrs['data-source'],attrs['href']))
        for key in ('href','src'):
            if key in attrs:self.links.append(attrs[key])

site=Path(sys.argv[1]).resolve()
navigation=json.loads(Path('site/navigation.json').read_text())
moves=navigation['moves']
def moved(path):
    for old,new in moves.items():
        if path==old or path.startswith(old+'/'):return new+path[len(old):]
    return path

# Compare with a separately built previous release when supplied. Only public
# fragments are stable, DOM IDs of controls may change.
pages={f:Page(f) for f in site.rglob('*.html')}
# Every page with a footer links the usage data page.
for f,page in pages.items():
    if not page.moved and '<footer>' in f.read_text():
        assert any(l.endswith('docs-telemetry.html') for l in page.links),f'{f} lacks the Usage data link'
# The usage data page names every way off and the second Ctrl+C rule exactly.
tel=(site/'library/docs-telemetry.html').read_text()
assert 'DO_NOT_TRACK=1</code>' in tel and 'three ways' not in tel,'usage data page: ways to turn it off'
assert 'within 15 seconds' in tel and 'off</code>, <code>no</code> and <code>0</code>' in tel,'usage data page: Ctrl+C or rc words'
if len(sys.argv)>2:
    baseline=Path(sys.argv[2]).resolve()
    assert baseline!=site and (baseline/'library/index.html').is_file(),baseline
    # A recording may move to another page, but not leave the site.
    shown={clip for page in pages.values() for clip in page.motion}
    for before in baseline.rglob('*'):
        if not before.is_file():continue
        after=site/before.relative_to(baseline)
        assert after.is_file(),f'Missing previous file {after}'
        if before.suffix=='.html':
            old,new=Page(before),pages[after]
            assert old.headings<=new.ids,(after,old.headings-new.ids)
            assert set(old.motion)<=shown,(before,set(old.motion)-shown)
        if before.suffix in ('.gif','.png','.webm','.mp4') and before.read_bytes()!=after.read_bytes():
            print('Inspect re-recorded media:',after)

expected={moved(f) for f in subprocess.check_output(['git','ls-files','docs','examples','agent-skill','packages/sdk/README.md'],text=True).splitlines() if not f.endswith(('.lock.yaml','docs/learning-paths.json','docs/api-browser-parity.json')) and not f.startswith(('docs/evidence/','examples/bench-corpus/','examples/ci-demo/'))}
expected.discard('examples/.npmignore')
expected={f for f in expected if re.sub('[^a-zA-Z0-9_-]','-',f.removesuffix('.md')) not in navigation['moved']}
catalog=pages[site/'library/index.html'].entries
assert expected<={name for name,_ in catalog},expected-{name for name,_ in catalog}
assert len(set(path for _,path in catalog))==len(catalog)
agents=(site/'llms.txt').read_text()
search=json.loads((site/'assets/search.json').read_text())
primary={row['href']:row for row in search if 'parent' not in row}
assert len(primary)==len(catalog)
assert set(primary)=={str((site/'library'/file).resolve().relative_to(site)) for _,file in catalog}
ids={row['id'] for row in search}
assert len(ids)==len(search),'Duplicate public ID'
version=json.loads(Path('package.json').read_text())['version']
handbook=(site/'llms-full.txt').read_text()
for row in search:
    href=row['href']
    assert row['destination'] in navigation['destinations'] and row['version']==version,href
    assert row['owner'] and row['format'] and row['id'] and set(row['related'])<=ids,href
    assert ']('+href+')' in agents,href
    if 'parent' in row:
        path,anchor=href.split('#')
        assert primary[path]['id']==row['parent'] and anchor in pages[site/path].ids,href
for path in navigation['destinations'].values():
    assert site/path in pages,path
for name,links in navigation['splits'].items():
    path=site/'library'/name
    for anchor,target in links.items():
        assert anchor in pages[path.with_suffix('.html')].ids,(name,anchor)
        assert ']('+target+')' in path.with_suffix('.md').read_text(),(name,target)

# A page that runs an example shows its YAML file in color.
from previews import missing
for path in [site/'docs.html',*(site/'library').glob('*.html')]:
    hidden=[name for _,name in missing(path.read_text())]
    assert not hidden,f'{path.name} runs {hidden} without showing it'

# Read the engine inventory separately from the rendered catalog.
api=json.loads(subprocess.check_output(['node','options.mjs'],cwd='site',text=True))
engines={name for group in api['executors'].values() for name in group}
assert {r['source'] for r in primary.values() if r['kind']=='Executor'}=={'reference/executor-'+n for n in engines|{'http','browser'}}
entries={(r['source'],r['title']):r for r in search if 'parent' in r}
schema=json.loads(Path('schemas/journey-v1.schema.json').read_text())
from check_reference import verify_reference
from test_yaml_reference import verify_yaml_reference
verify_reference(site,search,api,schema)
verify_yaml_reference(search,site)

# Flow-control fragments show the parent plan and link to matching prerequisites.
captures=json.loads(Path('site/captures.json').read_text())
for row in primary.values():
    if row['source'].startswith('examples/ai/flow-control/') and row['kind']=='YAML':
        path=site/row['href']
        key='compiled-order-replay' if row['source'].endswith('/compiled-branch.yaml') else 'example-'+re.sub('[^a-z0-9]+','-',row['source'].removeprefix('examples/'))
        caption=escape(captures[key]['caption'])
        body=path.read_text()
        if captures[key].get('view')=='text':assert key in pages[path].text and f'<figcaption>{caption} ' in body,path
        else:assert f'alt="{caption}"' in body and f'<figcaption>{caption} ' in body,path
        if row['source'].split('/')[-1].startswith('browser-'):
            for target in ('examples-ai-flow-control-README.html#review-a-larger-project','ref-intent.html#runtime-actions-and-evidence'):
                assert target in pages[path].links and ']('+target+')' in path.with_suffix('.md').read_text(),(path,target)

cli=(site/'library/ref-cli.html').read_text()
native=cli.split('id="native-ai-control-exports"',1)[1].split('id="choose-a-yaml-format"',1)[0]
workload=cli.split('id="workload-options"',1)[1]
for section,key,command in (
    (native,'native-control-export','miniperf compile --frozen journey.yaml --executor k6'),
    (native,'native-control-launch','miniperf runtime serve --frozen journey.yaml --export scripts'),
    (workload,'example-load-lab-k6-yaml','miniperf inspect k6-out --plain'),
):
    marker=f'data-motion="../assets/tours/{key}"'
    assert cli.count(marker)==1 and marker in section,key
    before=section.split(marker,1)[0].rsplit('<pre ',1)[-1].split('</pre>',1)[0]
    assert command in unescape(re.sub('<[^>]+>','',before)),key
assert ('reference/journey','AI flow control') in entries
commands=(site/'library/ref-cli-plan-compile-run.md').read_text()
assert 'driverless API' in commands and 'frozen decision limit' in commands

def action_keys(node):
    if isinstance(node,dict):
        yield from node.get('required',[])
        for choice in ('anyOf','oneOf','allOf'):
            for child in node.get(choice,[]):yield from action_keys(child)
        for branch in ('then','else'):
            yield from action_keys(node.get(branch))

actions=set(action_keys(schema['$defs']['step']))
assert {'assertText','assert-text','decide','switch','while','until','waitFor','wait-for'} <= actions
def labels(fmt):
    return {term for row in search if 'parent' in row and row['format']==fmt for term in [row['title'],*row['aliases']]}

journey=labels('Journey YAML')
for scope in ('','scenario','execution','tool','browser','ai','hook','projectHooks','localHooks','loopHooks'):
    node=schema['$defs'][scope] if scope else schema
    nodes=node.get('anyOf', [node]) if scope in ('browser','ai') else [node]
    fields={(scope+'.' if scope else '')+key for item in nodes for key in item.get('properties', {})}
    assert fields<=journey,fields-journey
workload=labels('Workload YAML')
assert set(api['workload'])<=workload|engines,set(api['workload'])-workload-engines
assert set(api['pluginHookEvents'])<=labels('SDK')
tools=set(re.findall(r'^### `(\w+)`$',Path('agent-skill/references/tools.md').read_text(),re.M))
assert tools and tools<=labels('MCP'),tools-labels('MCP')
assert 'STEP_FAILED' in labels('Error')
assert 'assertText' not in workload and 'assert-text' not in workload
assert actions<=journey,actions-journey
assert 'assert-text' in entries['reference/browser','assertText']['aliases']
assert entries['reference/workload','execution']['format']=='Workload YAML'

with zipfile.ZipFile(site/'assets/miniperf-examples.zip') as archive:
    files=set(subprocess.check_output(['git','ls-files','examples'],text=True).splitlines())
    files.discard('examples/.npmignore')
    assert files==set(archive.namelist()),files.symmetric_difference(archive.namelist())
    for name in files:
        assert archive.read(name)==Path(name).read_bytes(),name
        canonical=moved(name)
        if canonical!=name:
            content=archive.read(canonical)
            if name.endswith('/verify.test.mjs') and name!='examples/extension/verify.test.mjs':
                content=f"import '../{canonical.removeprefix('examples/')}';\n".encode()
            assert archive.read(name)==content,(name,canonical)
    for name,file in catalog:
        path=(site/'library'/file).resolve()
        assert path in pages,name
        href=path.relative_to(site).as_posix()
        assert primary[href]['source']==name,(name,href)
        assert pages[path].canonicals==['https://miniperf.io/'+href],href
        assert path.with_suffix('.md').read_text() in handbook,href
        if primary[href]['kind'] in ('Source','YAML'):
            assert path.with_suffix('.txt').read_bytes()==Path(name).read_bytes(),name
        assert ']('+href[:-5]+'.md)' in agents,name
        if name.endswith(('.yaml','.yml')):
            old=next((x for x in primary[href]['aliases'] if x.startswith('examples/')),name)
            recording='example-'+re.sub('[^a-z0-9]+','-',old[9:].lower())
            if old=='examples/journey/stock.yaml':recording='cmd-project-import-mcp'
            if old=='examples/ai/flow-control/compiled-branch.yaml':recording='compiled-order-replay'
            assert '../assets/tours/'+recording in pages[path].motion or recording in pages[path].text,name
for page in site.glob('library/guide-*.md'):
    text=page.read_text().lower()
    for stale in ('preview cli','preview archive','miniperf preview','install the preview','maxoperf-miniperf-0.1.1.tgz'):
        assert stale not in text,(page,stale)
assert (site/'library/reference.html').is_file()
# The replay clip belongs to step 3, not to the hero commands that also pass --frozen.
start=(site/'library/guide-start.html').read_text()
step3=start.index('Compile, inspect and replay</h2>')
assert start.index('Read the project</h2>')<step3<start.index('data-motion="../assets/tours/replay-project"')<start.index('Run what the recording shows</h2>')
terminal=(site/'library/docs-terminal.md').read_text()
for name in ('terminal-explain.png','terminal-applied.png','terminal-results.gif','terminal-control.gif'):
    assert f'](../assets/tours/{name})' in terminal and (site/'assets/tours'/name).is_file()
# Only executors have a recording among the parts and their category pages.
from reference import categories
listed={'reference/'+page for page,*_ in categories.values()}
parts={Path(r['href']).stem for r in primary.values() if r['kind']=='Module' or r['source'] in listed|{'reference/executor-http','reference/executor-browser'}}
for path,page in pages.items():
    if path.parent!=site/'library':continue
    assert all(page.languages) and page.tokens>=len(page.languages),path
    if page.moved:continue
    if path.name.startswith(('topic-','ref-')) and path.stem not in parts or path.name.endswith(('-yaml.html','-yml.html')):
        assert (page.motion or page.text) and '<article><figure>' not in path.read_text(),path
    for base in page.motion:
        for ext in ('.gif','.png'):
            assert (path.parent/(base+ext)).is_file(),(path,base)
captures=json.loads(Path('site/captures.json').read_text())
shown={Path(name).name for page in pages.values() for name in page.motion}
sys.path.insert(0,'site')
from check_hero import hero_problems
assert not hero_problems(captures['hero'],Path('site/assets/tours')),hero_problems(captures['hero'],Path('site/assets/tours'))
assert 'hero' not in shown
text={key for key,row in captures.items() if row.get('view')=='text'}
assert shown==set(captures)-{'compile','hero'}-text,shown.symmetric_difference(set(captures)-{'compile','hero'}-text)
typed={key for page in pages.values() for key in page.text}
assert typed==text,typed.symmetric_difference(text)
for path,page in pages.items():
    if path.name.startswith('ref-executor-') and path.stem not in ('ref-executor-http','ref-executor-browser'):
        engine=path.stem.removeprefix('ref-executor-')
        assert len(page.motion)==1 and engine+'.yaml' in captures[Path(page.motion[0]).name]['command'],path
    if path.name.startswith('ref-cli-'):
        command=path.stem.removeprefix('ref-cli-').replace('-',' ',1)
        if command!='plan compile-run':
            assert any('miniperf '+command in captures[Path(name).name]['command'] for name in [*page.motion,*page.text]),path
# The command a clip runs is a command the page shows (the clip's own transcript does not count).
def lines(text):return {' '.join(line.split()) for line in re.sub(r'\\\n',' ',text).split('\n') if line.strip()}
for path,page in pages.items():
    body=re.sub(r'<details class="transcript">.*?</details>','',path.read_text(),flags=re.S)
    shown_code=lines('\n'.join(html.unescape(re.sub(r'<[^>]+>','',block)) for block in re.findall(r'<pre[^>]*>(.*?)</pre>',body,re.S)))
    for name in page.motion:
        missing=lines(captures[Path(name).name]['command'])-shown_code
        assert not missing,(str(path),Path(name).name,sorted(missing))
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
