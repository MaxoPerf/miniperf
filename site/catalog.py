"""Generate static, linked guides and their plain-text counterparts."""
import json,re,html,os
from pathlib import Path
from urllib.parse import unquote
import markdown
from reference import references
from syntax import highlight,LANGUAGES
from recordings import clip,inline,lookup,topics,guides as guide_clips,captures,hero_text,hero_clip
from jinja2 import Environment,FileSystemLoader,StrictUndefined

groups={
 'setup':'Install and configure','ai':'AI and compilation','browser':'Browser testing',
 'agents':'Agents and MCP','data':'API, data and flows','load':'Performance testing',
 'engines':'Load executors','monitoring':'Monitoring','results':'Results and debugging',
 'cloud':'MaxoPerf and tunnels','tools':'SDK, tools and services'
}
routes={
 'setup':'start install installation','ai':'checkout compilation ai runtime native-api',
 'browser':'forest selectors playwright selenium','agents':'local-agents mcp agents',
 'data':'api-data correlation flows','load':'performance resize','engines':'controls k6 jmeter gatling locust',
 'monitoring':'monitoring monitor-extension cloud-monitoring','results':'results import-results',
 'cloud':'cloud-scale tunnels cloud','tools':'extension services sdk'
}
short={
 'native-api':'Export API tests','monitor-extension':'Build a monitor','import-results':'Import saved results',
 'correlation':'Automatic correlation','api-data':'API requests and variables','controls':'CSV and live controls',
 'start':'First local run','install':'Install MiniPerf','installation':'Automatic installs',
 'checkout':'Visual checkout','compilation':'Compilation patterns','ai':'Inspect a lock','runtime':'Runtime evaluation',
 'forest':'Check a cover image','selectors':'Selectors and assertions','local-agents':'Bring your own agent',
 'mcp':'Author and run via MCP','agents':'Operator skill','flows':'Reuse flows and directives',
 'performance':'Design a load test','resize':'Resize an API test','monitoring':'Monitor a slowdown',
 'cloud-monitoring':'Monitor cloud runs','results':'Read a verdict','cloud-scale':'Scale a mixed test',
 'tunnels':'Reach private targets','cloud':'Upload a journey','extension':'Build an extension',
 'services':'Tools and lifecycle hooks','sdk':'Scaffold a plugin',
 **{v.lower():v for v in ['k6','JMeter','Gatling','Locust','Selenium','Playwright']}
}
refs={
 'setup':'faq distribution native-tools schemas services-pip-install services-unpacker',
 'agents':'assistants local-agents SKILL tools errors','ai':'ai-compiler ai-negative-journeys inference-providers runtime-assertion api-runtime',
 'browser':'functional-capabilities services-proxy-recorder editor','data':'schema-fields journeys journey-internals apiritif-expressions',
 'load':'live-control terminal journey-benchmark','engines':'reader-plugins import-formats executors api-engine-slo native-api-parity dotnet-load gatling-generated jmeter-csv jmeter-grpc testng-source url-shorthand converters',
 'monitoring':'monitoring-sources monitoring-graphite monitoring-server-agent command datadog dynatrace elasticsearch influxdb loki mimir new-relic prometheus ssh','results':'result-diagnosis isolation-and-timing flow-conformance results phantom-phout replay-jmeter-evidence vegeta',
 'cloud':'maxoperf maxoperf-walkthrough remote cli-boundaries connect','tools':'internals services README feature-matrix feature-reference http-ai-parity guided-projects compatibility'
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
def group_for(src):
    path=Path(src)
    if src.startswith('examples/'):
        area=path.parts[1]
        if area=='journey':
            return next((g for g,names in example_groups.items() if path.stem in names.split()),'data')
        return {'extension':'tools','monitoring':'monitoring','load-lab':'engines','git-library':'tools','jvm-junit':'engines','python-pytest':'engines','mixed-load':'load',
                'checkout':'results','functional-replay':'results','mcp-result-tools':'agents','connect':'cloud','http-runtime':'ai','api-load':'load','inference-provider':'ai','hero':'load','apachebench':'engines',
                'browser-selection':'browser','browser-provider':'tools','secret-provider':'tools','shared-state-provider':'tools','shared-state':'load','secret-binding':'ai','maxoperf-walkthrough':'cloud','reporter-panel-hook':'tools','reader-plugin':'tools','phantom':'results','read-only-assertion.mjs':'ai','result-aggregator.mjs':'results','page-object':'browser','pipeline-plugin':'tools','guided':'browser','deployment':'tools'}[area]
    return next(g for g,names in refs.items() if path.stem in names.split())

def render(out,mp,tracked,pages,revision):
    template=Environment(loader=FileSystemLoader('.'),autoescape=True,undefined=StrictUndefined).get_template('docs.template')
    library=out/'library'
    library.mkdir()
    notes={}
    for file in ('example-notes','extra-notes','monitor-notes'):
        notes.update(json.loads(Path(file+'.json').read_text()))
    sources=sorted(f for f in tracked('docs')+tracked('examples')+tracked('agent-skill')+['packages/sdk/README.md'] if not f.endswith(('.lock.yaml','docs/learning-paths.json','docs/api-browser-parity.json')) and not f.startswith('docs/evidence/'))  # generated locks are not cookbook entries
    assert set(notes)=={f for f in sources if f.endswith(('.yaml','.yml'))},'Update the YAML cookbook for every example'
    links={name:re.sub('[^a-zA-Z0-9_-]','-',name.removesuffix('.md'))+'.html' for name in sources}
    assert len(set(links.values()))==len(links)
    catalog=[]
    content={}
    full=[]
    def add(src,file,title,group,kind,body,plain='',lead='',raw='',label=''):
        entry=dict(source=src,href='library/'+file,title=title,group=group,kind=kind,short=label or title)
        catalog.append(entry)
        md=''
        if plain:
            md=file.removesuffix('.html')+'.md'
            (library/md).write_text(plain)
            full.append(plain)
        content[file]=dict(body=body,lead=lead,markdown=md,raw=raw)
    def target(dest,src):
        if re.match(r'^(?:[a-z]+:|/)',dest):return dest
        if dest.startswith('#'):
            if src.startswith('site/') and dest[1:] in short:return 'guide-'+dest[1:]+'.html'
            return dest
        if dest.startswith('../assets/'):return dest
        if dest.startswith(('assets/','index.html')):return '../'+dest
        if dest.startswith('library/'):return dest[8:]
        raw,_,fragment=dest.partition('#')
        name=os.path.normpath(os.path.join(os.path.dirname(src),unquote(raw)))
        if name.startswith('site/guides/') and name.endswith('.md'):
            file='guide-'+Path(name).stem+'.html'
        else:file=links.get(name,'https://github.com/MaxoPerf/miniperf/blob/'+revision+'/'+name)
        return file+('#'+fragment if fragment else '')
    def convert(source,src):
        body=markdown.markdown(source,extensions=['tables','fenced_code','toc','sane_lists'])
        return re.sub('href="([^"]+)"',lambda m:'href="'+esc(target(html.unescape(m[1]),src))+'"',body)
    def guide_link(key):
        return f'<a href="guide-{key}.html">{esc(short[key])}</a>'
    pages['resize']=pages['performance']
    for group,keys in routes.items():
        for key in keys.split():
            path=Path('guides/'+key+'.md')
            file='guide-'+key+'.html'
            if path.exists():
                source=path.read_text()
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
                    body+='<h2>Recorded checkout actions</h2><pre><code class="language-yaml">'+esc(caption+'\n'+recorded)+'</code></pre>'
                    source+='\n## Recorded checkout actions\n\n```yaml\n'+caption+'\n'+recorded.rstrip()+'\n```\n'
                    body='<p><a href="../index.html#lab">Replay the checkout Lab ↗</a> · <a href="../assets/maxomart-checkout.zip">Download the recorded checkout ↓</a></p>'+body
                if key in ['k6','jmeter','gatling','locust','selenium','playwright']:
                    body+='<h2>Continue to MaxoPerf</h2><p>Check which scripts and data sources you can transfer in '+guide_link('cloud-scale')+'.</p>'
                if key in ['monitoring','cloud-monitoring']:
                    body+='<h2>Explore monitoring</h2><p><a href="docs-monitoring-graphite.html">Graphite</a> · <a href="docs-monitoring-server-agent.html">ServerAgent</a> · '+guide_link('cloud-monitoring' if key=='monitoring' else 'monitoring')+'</p>'
                plain=re.sub(r'\]\(([^)]+)\)',lambda m:']('+target(m[1],src)+')',source)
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
            add(src,file,title,group,'Guide',inline(body,key),plain,lead,label=short[key])
    for name,file in links.items():
        text=(mp/name).read_text()
        group=group_for(name)
        stem=Path(name).stem
        if name in notes:
            if not any(line.strip().startswith('#') or '  #' in line for line in text.splitlines()):raise ValueError('Missing comments in '+name)
            item=notes[name]
            guide=routes[group].split()[0]
            if '/load-lab/' in name:guide=stem.split('-')[0]
            if '/extension/' in name:guide='extension' if stem=='run' else 'services'
            if stem in ['checkout','forest','resize','tunnel','guidance','outputs','providers','compile-on-run','debug','live']:
                guide={'tunnel':'tunnels','guidance':'flows','outputs':'flows','providers':'local-agents','compile-on-run':'compilation','debug':'mcp','live':'compilation'}.get(stem,stem)
            if '/mixed-load/' in name:guide='cloud-scale'
            title=item['title']
            raw=file[:-5]+'.txt'
            (library/raw).write_text(text)
            base='Run from the directory containing the extracted examples folder.'
            if '/extension/' in name:base='Install the local plugin as described in the guide. Run from examples/extension.'
            md=f"""# {title}

{item['why']}

## Before you start

Read [{short[guide]}](guide-{guide}.html) for setup and permissions. [Download the project files](../assets/miniperf-examples.zip) and keep their paths intact. {base}

## Read the test

{item['read']}

```yaml
{text.rstrip()}
```

## Check the result

{item['verify']}

```sh
{item['command']}
```
"""
            body=markdown.markdown(md[md.index('## Before'):],extensions=['fenced_code'])
            tour='example-'+re.sub('[^a-z0-9]+','-',name[9:].lower())
            caption='Run the local example'
            if item['command'].startswith('miniperf plan'):caption='Inspect the execution plan'
            if 'project pack' in item['command']:caption='Inspect the package contents'
            if 'import-mcp' in item['command']:caption='Preview the MCP import'
            if stem=='run' and 'checkout/' in name:caption='Replay the failed assertion'
            add(name,file,title,group,'YAML',body+clip(tour,caption),md,item['why'],raw)
        elif name.endswith('.md'):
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
            plain=re.sub(r'\]\(([^)]+)\)',lambda m:']('+target(m[1],name)+')',text)
            add(name,file,title,group,'Reference',body,plain)
        else:
            title=name.removeprefix('examples/')
            if stem=='functional-capabilities':title='Functional executor capabilities'
            raw=file[:-5]+'.txt'
            (library/raw).write_text(text)
            lang=LANGUAGES[Path(name).suffix[1:]]
            add(name,file,title,group,'Source',f'<pre><code class="language-{lang}">'+esc(text)+'</code></pre>',f'# {title}\n\n```{lang}\n{text}\n```\n',raw=raw)
    for key,group,source in references():
        heading,rest=source.strip().split('\n',1)
        title=heading.removeprefix('# ')
        body=markdown.markdown(rest,extensions=['tables','fenced_code','toc','sane_lists'])
        body=re.sub('href="([^"]+)"',lambda m:'href="'+esc(target(html.unescape(m[1]),'site/ref/'+key+'.md'))+'"',body)
        kind='CLI' if key.startswith('cli') else 'Lookup'
        if key.startswith('executor-'):kind='Executor'
        body=lookup(body,key)
        keywords=' '.join(dict.fromkeys(re.findall(r'`([a-zA-Z][.a-zA-Z0-9_-]+)`',source)))
        flags=' '.join(sorted(set(re.findall(r'--[a-z][a-z0-9-]*',source))))
        add('reference/'+key,'ref-'+key+'.html',title,group,kind,body,source)
        catalog[-1]['terms']=keywords+' '+flags
    lookups=[row for row in catalog if row['kind'] in ('CLI','Lookup','Reference','Executor')]
    sections={'commands':'Commands and flags','executors':'Executor directory',**groups}
    reference_menu={key:[] for key in sections}
    reference_pages={'library/'+key+'.html':key for key in ('reference','commands','executors')}
    for row in lookups:
        key={'CLI':'commands','Executor':'executors'}.get(row['kind'],row['group'])
        reference_menu[key].append(row)
        reference_pages[row['href']]=key
    def publish(path,title,group,kind,body='',lead='',markdown='',raw='',entries=()):
        download=next((Path(row['source']).name for row in catalog if row['href']==path),'')
        desc=lead or f'{title} in MiniPerf. Browse the related guides, examples and reference files.'
        page=template.render(download=download,root='../' if '/' in path else '',groups=groups,catalog=catalog,path=path,
            reference_section=reference_pages.get(path),sections=sections,reference_menu=reference_menu,
            title=title,group=group,kind=kind,body=highlight(body),desc=desc,lead=lead,
            markdown=markdown,raw=raw,entries=entries)
        (out/path).write_text(page)
    for row in catalog:
        publish(row['href'],row['title'],row['group'],row['kind'],**content[Path(row['href']).name])
    def tiles(items):
        return '<div class="tiles">'+''.join(f'<a class="crate" href="{href}"><i>↗</i><b>{esc(title)}</b><small>{esc(text)}</small></a>' for href,title,text in items)+'</div>'
    publish('library/commands.html','Command line reference','setup','Reference',
        lead='Choose an operation or filter by flag. Each command lists its own options, short forms and value types.',
        entries=[r for r in lookups if r['kind']=='CLI' or r['source'] in ('reference/operator','reference/utilities')])
    publish('library/reference.html','Reference library','home','Reference',
        body=tiles([('commands.html','CLI flags and aliases','Find a command, switch or workload preset.'),
                    ('ref-journey.html','Journey YAML','Steps, data, flows, hooks and execution.'),
                    ('executors.html','Executor directory','Compare inputs, prerequisites and controls.'),
                    ('ref-workload.html','Workload YAML','Execution profiles, scenarios and overrides.'),
                    ('ref-browser.html','Browser actions','Page objects, selectors and assertions.'),
                    ('ref-intent.html','AI intent and runtime','Compile actions and control live evaluation.')]),
        lead='Filter by command, flag, YAML key, engine or topic. Each entry has a Markdown version for agents.',entries=lookups)
    engines=[row for row in lookups if row['kind']=='Executor']
    publish('library/executors.html','Executor directory','engines','Reference',
        lead=f'{len(engines)} registered executors. Each page covers setup, inputs, controls and limits. Lint checks the configuration without starting the target program.',entries=engines)
    hubs=[]

    for group,label in groups.items():
        subset=[r for r in catalog if r['group']==group]
        guides=[r for r in subset if r['kind']=='Guide']
        lead=' · '.join(r['short'] for r in guides)
        hubs.append(('topic-'+group+'.html',label,lead))
        key=topics[group]
        recording,_,caption=guide_clips[key]
        body='<h2>In the terminal</h2><p>Follow along in '+guide_link(key)+'.</p>'+clip(recording,caption)
        publish('library/topic-'+group+'.html',label,group,'Topic',body=body,lead=lead,entries=subset)
    featured=tiles([
        ('library/reference.html','Reference library','Look up commands, flags, YAML keys and every executor.'),
        ('library/guide-checkout.html','Perform checkout','Turn one instruction into 21 actions and verify the photo.'),
        ('library/guide-local-agents.html','Bring your agent','Connect Claude, Codex, agy or Cursor for compile and runtime.'),
        ('library/guide-performance.html','Design a load test','Choose a rate, feed CSV rows and set a pass criterion.'),
        ('library/docs-terminal.html','Read the live terminal','Watch a k6 run, inspect p95 and confirm a load change.'),
        ('library/guide-monitoring.html','Investigate a slowdown','Match local counters with measured application latency.'),
        ('library/guide-extension.html','Write an extension','Pass parameters into your own executor, service and hooks.'),
        ('library/guide-cloud-scale.html','Move to MaxoPerf','Check portability and the worker split before launching.')])
    publish('docs.html','What do you want to test?','home','Documentation',
        body=hero_clip('')+hero_text()+'<p><a href="library/guide-start.html">Run your first journey →</a> &nbsp; <a href="library/guide-install.html">Install MiniPerf</a></p>'+featured+'<h2>Explore all topics</h2>'+tiles([('library/'+p,t,d) for p,t,d in hubs]),
        lead='Start with a working project. Follow the steps in your terminal or give the Markdown guide to your agent.')
    publish('library/index.html','Developer library','home','All topics',body='<p><a href="reference.html">Browse the reference library →</a> · <a href="executors.html">All executors →</a></p>'+tiles(hubs)+'<h2>All guides and files</h2>',lead='Choose a topic or filter the full collection below. Each YAML example includes a walkthrough, source and verification instructions.',entries=catalog)
    examples=[r for r in catalog if r['kind']=='YAML']
    publish('library/examples.html','YAML cookbook','home','Examples',
        body='<a href="../assets/miniperf-examples.zip">Download all example projects ↓</a>',
        lead=f'{len(examples)} annotated examples. Keep the scripts, fixtures and data files beside each project. Read the setup instructions before running it.',entries=examples)
    search=[]
    for row in catalog:
        body=content[Path(row['href']).name]['body']
        headings=re.findall(r'<h[23][^>]*>(.*?)</h[23]>',body)
        search.append(dict(**row,section=groups[row['group']],headings=html.unescape(re.sub('<[^>]*>','',' '.join(headings)))))
    (out/'assets/search.json').write_text(json.dumps(search,ensure_ascii=False))
    index=['# MiniPerf','', '> Check the installed version and permissions before running. Never put credentials into YAML or prompts. Review traffic, tool access, cloud location and cost before a run.','',
        '- [Command line](library/commands.html)','- [Reference library](library/reference.html)','- [Executor directory](library/executors.html)','- [Start here](docs.html)','- [All guides and files](library/)','- [Examples with data and scripts](assets/miniperf-examples.zip)','- [Full Markdown](llms-full.txt)']
    for group,label in groups.items():
        index+=['',f'## {label}','']
        for row in catalog:
            if row['group']==group:
                href=row['href']
                index.append(f"- [{row['title']}]({href}) · [Markdown]({href[:-5]}.md) · {row['source']}")
    (out/'llms.txt').write_text('\n'.join(index)+'\n')
    (out/'llms-full.txt').write_text('# MiniPerf handbook\n\nLinks in each article resolve relative to library/.\n\n'+'\n\n---\n\n'.join(full))
