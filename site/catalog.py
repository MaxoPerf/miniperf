"""Generate static, linked guides and their plain-text counterparts."""
import json,re,html,os
from hashlib import sha256
from pathlib import Path
from urllib.parse import unquote
import markdown
from reference import categories,document_entries,references
from syntax import highlight,LANGUAGES
from recordings import show_commands
import previews
from recordings import clip,inline,lookup,topics,guides as guide_clips,captures,hero_text,hero_clip
from jinja2 import Environment,FileSystemLoader,StrictUndefined

groups={
 'setup':'Install and configure','ai':'AI and compilation','browser':'Browser testing',
 'agents':'Agents and MCP','data':'API, data and flows','load':'Performance testing',
 'engines':'Load executors','monitoring':'Monitoring','results':'Results and debugging',
 'cloud':'MaxoPerf and tunnels','tools':'SDK, tools and services','extending':'Extending MiniPerf'
}
navigation=json.loads(Path('navigation.json').read_text())
routes=navigation['guides']
destinations=[dict(title=k,href=v) for k,v in navigation['destinations'].items()]
# One place per page: ID to tab, group and position. The build fails for a page without one.
menu={key:(tab,section,n) for n,(tab,section,key) in enumerate(
    (tab,section,key) for tab,groups_ in navigation['menu'].items() for section,keys in groups_.items() for key in keys.split())}
moved=navigation['moved']
moves=navigation['moves']
legacy={new:old for old,new in moves.items()}
old_projects={p.split('/')[1] for p in moves}
module_tiles={
 'services':('Services','Prepare, watch and judge a run: passfail, monitoring, shellexec and more.'),
 'monitors':('Monitoring sources','Prometheus, Datadog, SSH and every other source, with YAML.'),
 'reporters':('Reporters','Console, JUnit XML, final statistics and InfluxDB.'),
 'schedulers':('Schedulers','Decide when each user starts an iteration.')
}
pages_of={slug:page for page,slug,*_ in categories.values()}
facets=('testType','executor','difficulty','requires','location','format')
origin='https://miniperf.io/'
short={}
refs={
 'setup':'faq telemetry distribution native-tools schemas services-pip-install services-unpacker',
 'agents':'assistants terminal-assistant hosted-assistant SKILL tools','ai':'inference-providers judge-assertions api-runtime sentences',
 'browser':'functional-capabilities services-proxy-recorder editor cloud-providers selenium-options playwright-options','data':'schema-fields journeys journey-syntax journey-internals apiritif-expressions',
 'load':'live-control terminal journey-benchmark bench failure-criteria','engines':'jmeter-options jmeter-protocols k6-options locust-options pytest mocha postman siege-apachebench reader-plugins import-formats executors api-engine-slo native-api-parity dotnet-load gatling-generated jmeter-csv jmeter-grpc testng-source url-shorthand',
 'monitoring':'monitoring-sources influxdb-reporter command datadog dynatrace elasticsearch influxdb loki mimir new-relic prometheus ssh','results':'errors ci native-reports result-diagnosis isolation-and-timing flow-conformance results phantom-phout replay-jmeter-evidence vegeta',
 'cloud':'maxoperf maxoperf-walkthrough remote cli-boundaries connect connect-manifest managed-worker','tools':'internals releasing contributor-testing services README feature-matrix feature-reference http-ai-parity guided-projects compatibility'
}
example_groups={
 'ai':'checkout browse sign-in compile-on-run live live-loop free-runtime providers mixed reviewed-form choose',
 'browser':'forest forest-agent elements browsers named-twins twins page-script named reserve library',
 'agents':'resource inventory stock runtime-lookup lookup warehouse cloud-agent',
 'cloud':'managed-reservation mcp-tunnel shared-workers tunnel exchange',
 'results':'debug debug-ai debug-interactive debug-fixture','load':'resize',
 'tools':'sdk-hooks loop-hooks activate',
}
esc=html.escape

def remap(name,mapping):
    for src,dest in mapping.items():
        if name==src or name.startswith(src+'/'):
            return dest+name[len(src):]
    return name

def public_file(name):
    stable=remap(name,legacy)
    return re.sub('[^a-zA-Z0-9_-]','-',stable.removesuffix('.md'))+'.html'

def recording(name):
    if name == 'examples/ai/flow-control/compiled-branch.yaml':return 'compiled-order-replay'
    return 'example-'+re.sub('[^a-z0-9]+','-',remap(name,legacy)[9:].lower())

def register(index,key,src):
    if key in index:
        raise ValueError(f'Duplicate {key}: {index[key]} and {src}')
    index[key]=src

def version_targets(version,path,archives):
    targets=[dict(version=version,href=None,current=True)]
    for archive in archives:
        equivalent=path in archive['paths']
        target=archive['root']+(path if equivalent else 'docs.html')
        targets.append(dict(version=archive['version'],href=target,current=False,home=not equivalent))
    return targets

def split_links(splits,content):
    """Old section addresses stay on their page and lead to the section's new home."""
    for parent,links in splits.items():
        article=content[parent+'.html']
        article['body']+='<h2 id="moved-sections">Moved sections</h2><ul>'
        article['plain']+='\n\n## Moved sections\n\n'
        for anchor,destination in links.items():
            path,_,section=destination.partition('#')
            if path not in content or (section and f'id="{section}"' not in content[path]['body']):
                raise ValueError(f'Stale split target {parent}#{anchor} → {destination}')
            if f'id="{anchor}"' in article['body']:
                raise ValueError(f'Duplicate fragment {parent}#{anchor}')
            label=anchor.replace('-',' ').capitalize()
            article['body']+=f'<li id="{esc(anchor)}"><a href="{esc(destination)}" data-moved>{esc(label)}</a></li>'
            article['plain']+=f'- [{label}]({destination})\n'
        article['body']+='</ul>'

def moved_page(name,to,anchors,content):
    """A static host cannot redirect: forward the old address and each old section, with and without scripts."""
    def title(target):
        path,_,anchor=target.partition('#')
        article=content.get(path)
        if not article or anchor and f'id="{anchor}"' not in article['body']:raise ValueError(f'Stale move {name} → {target}')
        return article['title']
    heading=title(to)
    rows=[(anchor,target,title(target)) for anchor,target in anchors.items()]
    data=json.dumps(anchors).replace('<','\\u003c')
    links=''.join(f'<li id="{esc(a)}"><a href="{esc(t)}">{esc(a.replace("-"," ").capitalize())}</a></li>' for a,t,_ in rows)
    page=f'''<!doctype html>
<html lang="en" data-moved><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(heading)} · MiniPerf</title>
<link rel="canonical" href="{origin}library/{to.partition('#')[0]}">
<script>const moved={data},anchor=location.hash.slice(1);location.replace(Object.hasOwn(moved,anchor)?moved[anchor]:{json.dumps(to)})</script>
<noscript><meta http-equiv="refresh" content="0; url={to}"></noscript>
</head><body><h1>This page moved</h1><p>Continue to <a href="{to}">{esc(heading)}</a>.</p><ul>{links}</ul></body></html>
'''
    text=f'# This page moved\n\nContinue to [{heading}]({to}).\n'+''.join(f'\n- [{a.replace("-"," ").capitalize()}]({t})' for a,t,_ in rows)+'\n'
    return page,text

def headings(body):
    outline=[]
    def heading(m):
        level,attrs,title=m.groups()
        found=re.search('id="([^"]+)"',attrs)
        anchor=found[1] if found else 'section-'+str(len(outline)+1)
        outline.append(dict(level=int(level),title=html.unescape(re.sub('<[^>]*>','',title)),anchor=anchor))
        return m[0] if found else f'<h{level} id="{anchor}"{attrs}>{title}</h{level}>'
    body=re.sub(r'<h(2)([^>]*)>(.*?)</h2>',heading,body,flags=re.S)
    return re.sub(r'<h([234])\b(?![^>]*\btabindex=)',r'<h\1 tabindex="-1"',body),outline

def article_meta(text):
    match=re.search(r'<!-- navigation (.*?) -->',text)
    return json.loads(match[1]) if match else {}

def group_for(src):
    if remap(src,moves).startswith('examples/extensions/'):return 'extending'
    src=remap(src,legacy)
    path=Path(src)
    if src.startswith('examples/'):
        area=path.parts[1]
        topics={'api':'data','README.md':'data','extensions':'tools','starter':'setup','performance':'load',
                'integrations':'cloud','browser':'browser','engines':'engines','ai':'ai'}
        if area in topics:return topics[area]
        if area=='journey':
            return next((g for g,names in example_groups.items() if path.stem in names.split()),'data')
        return {'extension':'tools','monitoring':'monitoring','load-lab':'engines','git-library':'tools','jvm-junit':'engines','python-pytest':'engines','mixed-load':'load',
                'checkout':'results','functional-replay':'results','mcp-result-tools':'agents','connect':'cloud','http-runtime':'ai','api-load':'load','inference-provider':'ai','hero':'load','apachebench':'engines',
                'browser-selection':'browser','browser-provider':'tools','secret-provider':'tools','shared-state-provider':'tools','shared-state':'load','secret-binding':'ai','maxoperf-walkthrough':'cloud','reporter-panel-hook':'tools','reader-plugin':'tools','phantom':'results','read-only-assertion.mjs':'ai','result-aggregator.mjs':'results','page-object':'browser','pipeline-plugin':'tools','guided':'browser','deployment':'tools'}.get(area,'data')
    topic=next((g for g,names in refs.items() if path.stem in names.split()),None)
    if not topic and path.suffix=='.json':return 'tools'
    if not topic:raise ValueError(f'Give {src} a topic in refs')
    return topic

def search_description(title,kind,lead,body,outline):
    """Use the page's actual answer and examples, including for generated references."""
    if kind=='Topic':
        return title+'. '+', '.join(lead.split(' · ')[:3])+'.' if lead else title
    paragraph=re.search(r'<p>(.+?)</p>',body,re.S)
    opening=lead or (html.unescape(re.sub('<[^>]+>','',paragraph[1])) if paragraph else '')
    opening=' '.join(opening.split())
    if not opening:
        opening=', '.join(item['title'] for item in outline[:3])
    if not lead:
        opening=title+'. '+opening
    if len(opening)<=175:return opening
    sentences=re.split(r'(?<=[.!?])\s+',opening)
    summary=sentences[0]
    for part in sentences[1:]:
        if len(summary)+len(part)>=175:break
        summary+=' '+part
    return summary if len(summary)<=175 else summary[:170].rsplit(' ',1)[0].rstrip('.,')+'…'

def project_card(members):
    """Group file searches by project, and derive facets from runnable entries."""
    project=members[0]['project']
    readme=next((r for r in members if r['source']==project+'/README.md'),None)
    examples=[r for r in members if r['kind']=='YAML' and r['source']==r.get('entrypoint',r['source'])]
    landing=readme or (examples or members)[0]
    aliases=list(landing['aliases'])
    for row in members:
        for path in [row['source'],*row['aliases']]:
            aliases.extend((path,Path(path).name))
    card=dict(landing,aliases=list(dict.fromkeys(aliases)))
    for field in facets:
        values=[]
        for item in ([readme] if readme else [])+examples:
            value=item.get(field,[])
            if field=='format' and value=='Reference':continue
            values.extend(value if isinstance(value,list) else [value])
        card[field]=list(dict.fromkeys(values))
    return landing,card

def write_markdown(path,text):
    """The copy button verifies the final download, including generated project links."""
    data=text.encode('utf-8')
    path.write_bytes(data)
    return sha256(data).hexdigest()

def reference_terms(source,entries):
    words=re.findall(r'`([a-zA-Z][.a-zA-Z0-9_-]+)`',source)
    words.extend(re.findall(r'--[a-z][a-z0-9-]*',source))
    for entry in entries:
        words.extend([entry['title'],*entry.get('aliases',[])])
    return ' '.join(dict.fromkeys(words))

def render(out,mp,tracked,pages,revision,latest):
    version=json.loads((mp/'package.json').read_text())['version']
    owners={}
    for area in json.loads((mp/'docs/feature-matrix.json').read_text())['areas'].values():
        for name in area['reference']:
            owners.setdefault(name,area['owner'])
    routes=navigation['guides'].copy()
    guide_meta={}
    for path in sorted(Path('guides').glob('*.md')):
        meta=guide_meta[path.stem]=article_meta(path.read_text())
        short[path.stem]=meta.pop('short',path.read_text().splitlines()[0].removeprefix('# '))
        if not any(path.stem in keys.split() for keys in routes.values()):
            group=meta['group']
            routes[group]+=' '+path.stem
    template=Environment(loader=FileSystemLoader('.'),autoescape=True,undefined=StrictUndefined).get_template('docs.template')
    library=out/'library'
    library.mkdir()
    notes={}
    for file in ('example-notes','extra-notes','monitor-notes'):
        notes.update(json.loads(Path(file+'.json').read_text()))
    sources=sorted(f for f in tracked('docs')+tracked('examples')+tracked('agent-skill')+['packages/sdk/README.md'] if not f.endswith(('.lock.yaml','docs/learning-paths.json','docs/api-browser-parity.json')) and not f.startswith(('docs/evidence/','examples/bench-corpus/','examples/ci-demo/')))  # generated locks and benchmark fixtures (graded by `miniperf bench`, not user examples) are not cookbook entries
    # Compatibility copies share the original public file with their canonical project.
    tracked_sources=set(sources)
    sources=[src for src in sources if (new:=remap(src,moves))==src or new not in tracked_sources]
    sources=[src for src in sources if public_file(src)[:-5] not in moved]
    missing=set(notes)^{f for f in sources if f.endswith(('.yaml','.yml'))}
    if missing:raise ValueError(f'Update the YAML cookbook for {sorted(missing)}')
    links={name:public_file(name) for name in sources}
    for name,file in list(links.items()):
        links[remap(name,legacy)]=file
    catalog=[]
    content={}
    ids={}
    by_file={}
    subentries=[]
    def add(src,file,title,group,kind,body,plain='',lead='',raw='',label='',**meta):
        key=meta.get('id',file[:-5])
        register(ids,key,src)
        register(by_file,file,src)
        if src.startswith('examples/'):place=('Examples','',0)
        elif kind=='CLI' and key not in menu:place=('Reference','Commands',-1)
        # Parts follow their category page in the menu, which shows them only inside that category.
        elif 'category' in meta:place=(*menu[meta['category']][:2],menu[meta['category']][2]+.5)
        elif kind=='Source' or src.endswith('.json'):place=('Contributors','Inside MiniPerf',9999)
        elif key in menu:place=menu[key]
        else:raise ValueError(f'Give {key} ({src}) a place in the menu of navigation.json')
        entry=dict(source=src,href='library/'+file,title=title,group=group,kind=kind,short=label or title,
                   id=key,destination=place[0],section=place[1],place=place[2],topic=groups[group],order=len(catalog),
                   owner=owners.get(src,'MiniPerf maintainers'),aliases=navigation['oldTitles'].get(file[:-5],[]),version=version,format=kind,terms='',category='',
                   related=navigation['related'].get(key,[]))
        details=meta.pop('entries',[])
        entry.update(meta)
        if entry['destination'] not in navigation['destinations']:raise ValueError(src)
        if src.startswith('examples/') and src!='examples/README.md':
            old=remap(src,legacy)
            directory='/'.join(src.split('/')[:2 if src.split('/')[1] in old_projects else 3])
            if entry.setdefault('project',directory)!=directory:raise ValueError(f'Stale project for {src}: {entry["project"]}')
            if old!=src:entry['aliases']=[*entry['aliases'],old]
        for item in details:
            register(ids,item['id'],src)
            if f'id="{item["anchor"]}"' not in body:raise ValueError(f'Stale anchor in {src}: {item["anchor"]}')
            subentries.append({**entry,'related':[],'aliases':[],**item,'parent':key,'href':entry['href']+'#'+item['anchor']})
        if details or src.startswith('reference/'):
            entry['terms']=reference_terms(plain if src.startswith('reference/') else '',details)
        catalog.append(entry)
        content[file]=dict(title=title,body=body,lead=lead,markdown=file[:-5]+'.md',plain=plain,raw=raw)
    def target(dest,src):
        # Published package links must use the examples and pages from this build.
        if dest.startswith(origin+'library/'):return dest[len(origin+'library/'):]
        if dest.startswith((origin+'assets/',origin+'llms')):return '../'+dest[len(origin):]
        if dest=='https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md':
            return 'guide-extending.html'
        if re.match(r'^(?:[a-z]+:|/)',dest):return dest
        if dest.startswith('#'):
            if src.startswith('site/') and any(dest[1:] in keys.split() for keys in routes.values()):return 'guide-'+dest[1:]+'.html'
            return dest
        if dest.startswith('../assets/'):return dest
        if dest.startswith(('assets/','index.html','llms.txt','docs.html')):return '../'+dest
        if re.match(r'^[\w-]+\.html(?:#|$)',dest):return dest
        if dest.startswith('library/') and dest.partition('#')[0].endswith('.html'):return dest[8:]
        raw,_,fragment=dest.partition('#')
        name=os.path.normpath(os.path.join(os.path.dirname(src),unquote(raw)))
        if name.startswith('site/assets/'):file='../'+name[5:]
        elif name.startswith('site/ref/') and name.endswith('.md'):
            file='ref-'+Path(name).stem+'.html'
        elif name.startswith('site/guides/') and name.endswith('.md'):
            file='guide-'+Path(name).stem+'.html'
        else:file=links.get(name,'https://github.com/MaxoPerf/miniperf/blob/'+revision+'/'+name)
        return file+('#'+fragment if fragment else '')
    def plain_links(text,src):
        return re.sub(r'\]\(([^)]+)\)',lambda m:']('+target(m[1],src)+')',text)
    def convert(source,src):
        body=markdown.markdown(source,extensions=['tables','fenced_code','toc','sane_lists','attr_list'])
        return re.sub('href="([^"]+)"',lambda m:'href="'+esc(target(html.unescape(m[1]),src))+'"',body)
    def guide_link(key):
        return f'<a href="guide-{key}.html">{esc(short[key])}</a>'
    for key,page in pages.items():short[key]=page['title']
    for group,keys in routes.items():
        for key in keys.split():
            if 'guide-'+key in moved:continue
            path=Path('guides/'+key+'.md')
            file='guide-'+key+'.html'
            if path.exists():
                source=re.sub(r'<!-- navigation .*? -->\n?','',path.read_text())
                title,body=source.split('\n',1)
                title=title.removeprefix('# ')
                src='site/'+str(path)
                intro,_,rest=body.strip().partition('\n\n')
                lead=re.sub(r'\[([^]]+)\]\([^)]+\)',r'\1',intro).replace('`','').replace('**','')
                body=convert(rest,src)
                if key in ['k6','jmeter','gatling','locust']:
                    body+='<p>Use one HTTP project across four engines with '+guide_link('native-api')+'.</p>'
                if key=='checkout':
                    recorded=json.loads(Path('assets/checkout.json').read_text())['compiled']
                    caption='# Inspect each action in order. Only the visual check stays live.'
                    body+='<h2 id="section-6">Recorded checkout actions</h2><pre><code class="language-yaml">'+esc(caption+'\n'+recorded)+'</code></pre>'
                    source+='\n## Recorded checkout actions\n\n```yaml\n'+caption+'\n'+recorded.rstrip()+'\n```\n'
                    body='<p><a href="../#lab">Replay the checkout Lab ↗</a> · <a href="../assets/maxomart-checkout.zip">Download the recorded checkout ↓</a></p>'+body
                if key in ['k6','jmeter','gatling','locust','selenium','playwright']:
                    body+='<h2>Continue to MaxoPerf</h2><p>Check which scripts and data sources you can transfer in '+guide_link('cloud-scale')+'.</p>'
                if key in ['monitoring','cloud-monitoring']:
                    body+=f'<h2 id="section-{9 if key=="monitoring" else 8}">Explore monitoring</h2><p><a href="ref-modules.html#graphite-series">Graphite</a> · <a href="ref-modules.html#serveragent-peers">ServerAgent</a> · '+guide_link('cloud-monitoring' if key=='monitoring' else 'monitoring')+'</p>'
                plain=plain_links(source,src)
            else:
                p=pages[key]
                title,lead=p['title'],p['desc']
                src='site/'+key
                body=re.sub('href="([^"]+)"',lambda m:'href="'+target(m[1],src)+'"',p['body'])
                body=body.replace('src="assets/','src="../assets/')
                body=re.sub('<img class="demo"[^>]+>','',body)
                article=re.sub('<button .*?</button>','',body,flags=re.S)
                article=re.sub('<a href="([^"]+)"[^>]*>(.*?)</a>',r'[\2](\1)',article)
                article=re.sub(r'<pre><code class="language-([^"]+)">',lambda m:'\n```'+m[1]+'\n',article)
                article=article.replace('<h2>','## ').replace('</code></pre>','\n```\n\n')
                plain='# '+title+'\n\n'+lead+'\n\n'+html.unescape(re.sub('<[^>]+>','',re.sub('</(?:p|h2)>','\n\n',article)))
            meta={'id':'guide.'+key,**guide_meta.get(key,{})}
            meta.pop('group',None)
            add(src,file,title,group,'Guide',inline(body,key),plain,lead,label=short[key],**meta)
    for name in sources:
        file=links[name]
        text=(mp/name).read_text()
        group=group_for(name)
        stem=Path(name).stem
        if name in notes:
            if not any(line.strip().startswith('#') or '  #' in line for line in text.splitlines()):raise ValueError('Missing comments in '+name)
            item=notes[name]
            guide='first-api' if name=='examples/api/first-run/books.yaml' else routes[group].split()[0]
            if '/load-lab/' in name:guide='request-lists' if stem=='miniperf-list' else stem.split('-')[0]
            if '/extension/' in name:guide='extension' if stem=='run' else 'services'
            if stem in ['checkout','forest','tunnel','guidance','outputs','providers','compile-on-run','debug','live']:
                guide={'tunnel':'tunnels','guidance':'flows','outputs':'flows','providers':'local-agents','compile-on-run':'compilation','debug':'mcp','live':'compilation'}.get(stem,stem)
            if '/mixed-load/' in name:guide='cloud-scale'
            if '/ai/flow-control/' in name:guide='http-decisions'
            title=item['title']
            raw=file[:-5]+'.txt'
            (library/raw).write_text(text)
            base='Run from the directory containing the extracted examples folder.'
            if '/extension/' in name:base=f'Install the local plugin as described in the guide. Run from {Path(name).parent}.'
            parent=item.get('entrypoint',name)
            if parent not in links:raise ValueError(f'Stale entrypoint {parent} for {name}')
            if parent!=name:base+=f' Run the parent [{parent}]({links[parent]}) to use this fragment.'
            prerequisites=f'Read [{short[guide]}](guide-{guide}.html) for setup and permissions.'
            if '/ai/flow-control/' in name and item['testType']=='Browser':
                readme=links['examples/ai/flow-control/README.md']
                prerequisites=(f'Read [the browser project setup]({readme}#review-a-larger-project) before running. '
                               'Live browser questions require a vision model. Review [the browser evidence sent to the model](ref-intent.html#runtime-actions-and-evidence).')
            # The command may run a parent file: show every other tracked YAML it names.
            other=''.join(f'\n`{path}`\n\n```yaml\n{(mp/path).read_text().rstrip()}\n```\n'
                          for path in dict.fromkeys(re.findall(r'[\w./-]+\.ya?ml',item['command']))
                          if path in links and path!=name and not path.endswith('.lock.yaml'))
            check=item['verify']
            if '--runtime-model fixture' in item['command'] or '--runtime-model reader' in item['command'] or '--judge-model fixture' in item['command']:
                check+=(' The recording answers with a scripted stand-in on 127.0.0.1, not a model: give your own provider, model and endpoint.')
            if 'miniperf run examples/api/journey/' in item['command'] and ':41417' in text:
                check+=' Start `node examples/api/journey/server.mjs` in another terminal first.'
            md=f"""# {title}

{item['why']}

## Before you start

{prerequisites} [Download the project files](../assets/miniperf-examples.zip) and keep their paths intact. {base}

## Read the test

{item['read']}

```yaml
{text.rstrip()}
```
{other}
## Check the result

{check}

```sh
{item['command']}
```
"""
            body=markdown.markdown(md[md.index('## Before'):],extensions=['fenced_code'])
            tour=recording(name)
            caption='Run the local example'
            if item['command'].startswith('miniperf plan'):caption='Inspect the execution plan'
            if 'project pack' in item['command']:caption='Inspect the package contents'
            if 'import-mcp' in item['command']:caption='Preview the MCP import'
            if stem=='run' and 'checkout/' in name:caption='Replay the failed assertion'
            if '/ai/flow-control/' in name:caption=captures[tour]['caption']
            meta={k:item[k] for k in (*facets,'project','entrypoint') if k in item}
            old=remap(name,legacy)
            if old!=name and old.split('/')[1]+'/' in captures.get(tour,{}).get('command',old.split('/')[1]+'/'):
                note=f'The recording uses the original project layout. Open {name} in the current download.'
                body+='<p>'+esc(note)+'</p>'
                md+='\n'+note+'\n'
            add(name,file,title,group,'YAML',body+clip(tour,caption),md,item['why'],raw,**meta)
        elif name.endswith('.md'):
            meta=article_meta(text) if name.startswith('examples/') else {}
            if meta:text=re.sub(r'<!-- navigation .*? -->\n?','',text)
            text,meta['entries']=document_entries(name,text)
            heading=re.search(r'^# (.+)$',text,re.M)
            title=heading[1] if heading else name
            if name=='packages/sdk/README.md':title='MiniPerf extension SDK'
            if name=='docs/terminal.md':
                intro,rest=text.split('\n\n',1)
                text=intro+'\n\n'+Path('terminal.md').read_text()+'\n'+rest
            body=convert(text,name)
            if name=='docs/api-runtime.md':
                body+='<p>'+guide_link('native-api')+'</p>'+clip('native-verdict','Compare two k6 runs with identical status codes.')
            if name=='docs/terminal.md':
                for panel,caption in [('results','Dashboard and keyboard help'),('control','Resize from one to two users')]:
                    base='../assets/tours/terminal-'+panel
                    figure=f'<figure><img alt="{caption}" width="1010" height="468" data-motion="{base}" src="{base}.png"><figcaption>{caption} <button class="toggle">Play</button></figcaption></figure>'
                    marker=f'<p><a href="{base}.gif">'
                    assert marker in body
                    body=body.replace(marker,figure+marker)
            body=re.sub('<h1[^>]*>.*?</h1>','',body,count=1)
            plain=plain_links(text,name)
            add(name,file,title,group,'Reference',body,plain,**meta)
        else:
            title=name.removeprefix('examples/')
            if stem=='functional-capabilities':title='Functional executor capabilities'
            raw=file[:-5]+'.txt'
            (library/raw).write_text(text)
            lang=LANGUAGES[Path(name).suffix[1:]]
            add(name,file,title,group,'Source',f'<pre><code class="language-{lang}">'+esc(text)+'</code></pre>',f'# {title}\n\n```{lang}\n{text}\n```\n',raw=raw)
    for key,group,source,*metadata in references():
        heading,rest=source.strip().split('\n',1)
        title=heading.removeprefix('# ')
        kind='CLI' if key.startswith('cli') else 'Lookup'
        # `mcp-tools` is a category page, not the part `tools` of `mcp`.
        slug='' if key in pages_of.values() else next((slug for slug in pages_of if key.startswith(slug+'-')),'')
        name=key.removeprefix(slug+'-')
        if slug:kind='Executor' if slug=='executor' else 'Module'
        source_file='site/ref/'+('cli.md' if kind=='CLI' else 'executors.json' if slug=='executor' and not Path(f'ref/modules/executors/{name}.md').exists()
                                 else f'modules/{pages_of[slug]}/{name}.md' if slug else f'modules/{key}.md' if key in pages_of.values() else key+'.md')
        body=convert(rest,source_file)
        # Only registered executors and the long references have a recording.
        if source_file.find('/modules/')<0:body=lookup(body,key)
        meta={'id':'ref.'+key,**({'category':'ref.'+pages_of[slug]} if slug else {}),'owner':owners.get(source_file,'MiniPerf maintainers'),**(metadata[0] if metadata else {})}
        add('reference/'+key,'ref-'+key+'.html',title,group,kind,body,plain_links(source,source_file),**meta)
    split_links(navigation['splits'],content)
    for row in catalog+subentries:
        for key in row['related']:
            if key not in ids:raise ValueError(f'Unknown related ID {key} in {row["source"]}')
    catalog.sort(key=lambda r:-1 if r['id']=='guide.first-api' else r['order'])
    by_path={r['href']:r for r in catalog}
    projects=[]
    for project in sorted({r['project'] for r in catalog if 'project' in r}):
        members=[r for r in catalog if r.get('project')==project]
        landing,card=project_card(members)
        projects.append(card)
        for row in members:
            row['supporting']=row!=landing
            row['projectHref']=landing['href']
        article=content[Path(landing['href']).name]
        links_md=''.join(f'\n- [{r["source"]}]({Path(r["href"]).name})' for r in members if r!=landing)
        if links_md:
            heading='All files in this project' if '## Project files' in article['plain'] else 'Project files'
            listing=f'\n\n## {heading}\n'+links_md+'\n'
            article['plain']+=listing
            article['body']+=markdown.markdown(listing)
    unused=set(menu)-set(ids)
    if unused:raise ValueError(f'No page for menu entries {sorted(unused)}')
    menus={d['title']:sorted((r for r in catalog if r['destination']==d['title'] and not r.get('supporting') and r['kind']!='Source'),key=lambda r:r['place']) for d in destinations}
    menus['Examples']=projects
    menus['Library']=[]
    lookups=menus['Reference']
    sections={section:section for tab in navigation['menu'].values() for section in tab}
    reference_pages={'library/commands.html':'Commands'}
    sitemap=[origin,origin+'releases/']
    def publish(path,title,group,kind,body='',lead='',markdown='',raw='',entries=(),plain=''):
        row=by_path.get(path,{})
        download=Path(row.get('source','')).name
        markdown_hash=write_markdown(library/markdown,plain) if markdown else ''
        active=row.get('destination') or next((d['title'] for d in destinations if d['href']==path),'Reference' if path in reference_pages else 'Library')
        chain=menus[active]
        position=next((i for i,r in enumerate(chain) if r['href']==path),-1)
        previous=chain[position-1] if position>0 else None
        following=chain[position+1] if position+1<len(chain) and (position>=0 or path==navigation['destinations'][active]) else None
        body,outline=headings(previews.show(body))
        canonical=origin+path.replace('library/index.html','library/')
        indexable=kind!='Source' and not row.get('supporting')
        if indexable:sitemap.append(canonical)
        if row.get('supporting'):title+=' · '+row['source']
        if kind=='Topic':title+=' guides and examples'
        desc=search_description(title,kind,lead,body,outline)
        for image,size in [('monitoring.svg',(760,358)),('tours/terminal-explain.png',(1010,468)),('tours/terminal-applied.png',(1010,468))]:
            body=body.replace(f'src="../assets/{image}" />',f'src="../assets/{image}" width="{size[0]}" height="{size[1]}" />')
        # Scroll wide tables independently while preserving native column sizing.
        body=body.replace('<table>', '<div class="table-wrap"><table>').replace('</table>', '</table></div>')
        page=template.render(download=download,root='../' if '/' in path else '',groups=groups,catalog=catalog,path=path,
            destinations=destinations,active=active,previous=previous,next=following,projects=projects,menus=menus,
            versions=version_targets(latest,path,navigation['versions']),outline=outline,canonical=canonical,indexable=indexable,row=row,
            section=row.get('section') or reference_pages.get(path),sections=sections,old_sections=navigation['hubs'].get(Path(path).stem,'').split(),by_section=path==navigation['destinations'].get(active) and active!='Examples',
            title=title,group=group,kind=kind,body=highlight(show_commands(body)),desc=desc,lead=lead,
            markdown=markdown,markdown_hash=markdown_hash,raw=raw,entries=entries)
        (out/path).write_text(page)
    for article in content.values():
        for field in ('body','plain','lead'):
            article[field]=article[field].replace('{{miniperf-version}}',version)
    for row in catalog:
        publish(row['href'],row['title'],row['group'],row['kind'],**{k:v for k,v in content[Path(row['href']).name].items() if k!='title'})
    titles={**{file:dict(title=a['title'],body=a['body']) for file,a in content.items()},'guides.html':dict(title='Guides',body=''),**{f'topic-{g}.html':dict(title=label,body='') for g,label in groups.items()}}
    for name,row in moved.items():
        page,text=moved_page(name,row['to'],row.get('anchors',{}),titles)
        (library/(name+'.html')).write_text(page)
        write_markdown(library/(name+'.md'),text)
    def tiles(items):
        return '<div class="tiles">'+''.join(f'<a class="crate" href="{href}"><i>↗</i><b>{esc(title)}</b><small>{esc(text)}</small></a>' for href,title,text in items)+'</div>'
    for section,description in [('Guides','Follow a MiniPerf tutorial to test an API, record a browser journey, run a load test or build a plugin. Each guide includes a working example.'),
        ('Concepts','Understand how a plain sentence becomes a fixed action, when a model is asked and how a verdict is measured.'),
        ('Contributors','How the engine works inside, for people who change MiniPerf. You do not need these pages to write or run a test.')]:
        publish(navigation['destinations'][section],section,'home',section,lead=description,entries=menus[section])
    publish('library/commands.html','Command line reference','setup','Reference',
        lead='Choose an operation or filter by flag. Each command lists its own options, short forms and value types.',
        entries=[r for r in lookups if r['kind']=='CLI' or r['source'] in ('reference/operator','reference/utilities')])
    publish('library/reference.html','Reference library','home','Reference',
        body=tiles([('commands.html','CLI flags and aliases','Find a command, switch or workload preset.'),
                    ('ref-journey.html','Journey YAML','Steps, data, flows, hooks and execution.'),
                    ('ref-executors.html','All engines','Every engine with a YAML example.'),
                    *((f'ref-{page}.html',*about) for page,about in module_tiles.items()),
                    ('ref-workload.html','Workload YAML','Execution profiles, scenarios and overrides.'),
                    ('ref-browser.html','Browser actions','Page objects, selectors and assertions.'),
                    ('ref-intent.html','AI intent and runtime','Compile actions and control live evaluation.'),
                    ('guide-extending.html','Extending MiniPerf','Find the right SDK interface and a working example.')]),
        lead='Filter by command, flag, YAML key, engine or topic. Each entry has a Markdown version for agents.',entries=lookups)
    hubs=[]

    for group,label in groups.items():
        subset=[r for r in catalog if r['group']==group]
        guides=[r for r in subset if r['kind']=='Guide']
        lead=' · '.join(r['short'] for r in guides)
        hubs.append(('topic-'+group+'.html',label,lead))
        key=topics[group]
        clip_id,_,caption=guide_clips[key]
        body='<h2>In the terminal</h2><p>Follow along in '+guide_link(key)+'.</p>'+clip(clip_id,caption)
        publish('library/topic-'+group+'.html',label,group,'Topic',body=body,lead=lead,entries=subset)
    featured=tiles([
        ('library/reference.html','Reference library','Look up commands, flags, YAML keys and every executor.'),
        ('library/guide-checkout.html','Perform checkout','Turn one instruction into 21 actions and verify the photo.'),
        ('library/guide-local-agents.html','Bring your agent','Connect Claude, Codex, agy or Cursor for compile and runtime.'),
        ('library/guide-performance.html','Design a load test','Choose a rate, feed CSV rows and set a pass criterion.'),
        ('library/docs-terminal.html','Read the live terminal','Watch a k6 run, inspect p95 and confirm a load change.'),
        ('library/guide-monitoring.html','Investigate a slowdown','Match local counters with measured application latency.'),
        ('library/guide-extending.html','Extending MiniPerf','Choose a plugin, provider or hook and test it locally.'),
        ('library/guide-cloud-scale.html','Move to MaxoPerf','Check portability and the worker split before launching.')])
    first='library/guide-first-api.html'
    paths=tiles([
        (first,'API','Install MiniPerf and check a local response.'),
        ('library/guide-performance.html','Load','Add virtual users and failure criteria.'),
        ('library/guide-start.html','Browser','Compile and replay a browser journey.'),
        ('library/guide-compilation.html','AI','Choose when to compile and when to evaluate.'),
        ('library/ref-executors.html','Existing scripts','Run your existing test with a supported engine.'),
        ('library/guide-mcp.html','Agents','Connect a coding assistant over MCP.')])
    publish('docs.html','Get started','home','Documentation',
        body=f'<p><a href="{first}">Run your first API test →</a> · <a href="assets/miniperf-examples.zip">Download the examples</a></p>'
             +'<h2>Choose a learning path</h2>'+paths+'<h2>Choose a test format</h2><p>Use <a href="library/ref-journey.html">Journey YAML</a> for <code>scenarios.&lt;name&gt;.steps</code> or <a href="library/ref-workload.html">Workload YAML</a> for executor-driven <code>execution</code>. <a href="library/ref-executors.html">Compare executors</a>.</p>'
             +'<h2>Explore more tasks</h2>'+featured+'<h2>Explore all topics</h2>'+tiles([('library/'+p,t,d) for p,t,d in hubs])
             +'<h2>Watch a load test and AI checkout</h2>'+hero_clip('')+hero_text(),
        lead='MiniPerf runs API, browser and load tests locally. Start with one request and check the verdict. MaxoPerf adds optional managed execution.')
    publish('library/index.html','Developer library','home','All topics',body='<p><a href="reference.html">Browse the reference library →</a> · <a href="ref-executors.html">All executors →</a></p>'+tiles(hubs)+'<h2>All guides and files</h2>',lead='Choose a topic or filter the full collection below. Each YAML example includes a walkthrough, source and verification instructions.',entries=catalog)
    publish('library/examples.html','Examples','home','Examples',
        body='<a href="../assets/miniperf-examples.zip">Download all example projects ↓</a>',
        lead=f'{len(projects)} projects. Keep the scripts, fixtures and data files together. Read the setup instructions before running each project.',entries=projects)
    (out/'sitemap.xml').write_text('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+''.join(f'<url><loc>{esc(url)}</loc></url>\n' for url in sitemap)+'</urlset>\n')
    search=[]
    project_search={card['href']:dict(aliases=card['aliases'],projectFormats=card['format']) for card in projects}
    # Exact search ties use index order. Keep the general option (e.g. --frozen)
    # ahead of its command-specific variants on the CLI overview.
    scoped=lambda row:row['kind']=='CLI' and row['title'].startswith('--') and row['anchor'].startswith('cmd-')
    for row in catalog+sorted(subentries,key=scoped):
        body=content[Path(row['href'].partition('#')[0]).name]['body']
        labels=re.findall(r'<h[23][^>]*>(.*?)</h[23]>',body)
        search.append({**row,**project_search.get(row['href'],{}),
                       'section':groups[row['group']],'headings':'' if 'parent' in row else html.unescape(re.sub('<[^>]*>','',' '.join(labels)))})
    (out/'assets/search.json').write_text(json.dumps(search,ensure_ascii=False))
    index=['# MiniPerf','', '> Check the installed version and permissions before running. Never put credentials into YAML or prompts. Review traffic, tool access, cloud location and cost before a run.','',
        '- [Command line](library/commands.html)','- [Reference library](library/reference.html)','- [Executor directory](library/ref-executors.html)','- [Start here](docs.html)','- [All guides and files](library/)','- [Examples with data and scripts](assets/miniperf-examples.zip)','- [Full Markdown](llms-full.txt)']
    for group,label in groups.items():
        index+=['',f'## {label}','']
        for row in catalog:
            if row['group']==group:
                href=row['href']
                index.append(f"- [{row['title']}]({href}) · [Markdown]({href[:-5]}.md) · {row['source']}")
    index+=['','## Direct reference entries','']+[f"- [{r['title']}]({r['href']}) · [Markdown]({r['href'].partition('#')[0][:-5]}.md)" for r in subentries]
    index.append('- [Release notes](releases/)')
    (out/'llms.txt').write_text('\n'.join(index)+'\n')
    full=[article['plain'] for article in content.values()]
    (out/'llms-full.txt').write_text('# MiniPerf handbook\n\nLinks in each article resolve relative to library/.\n\n'+'\n\n---\n\n'.join(full))
