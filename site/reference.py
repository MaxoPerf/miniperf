"""Generate lookup pages directly from the CLI declarations and runtime registries."""
import json,re,subprocess
from itertools import product
from pathlib import Path

sections={
    'journey':'data','browser':'browser','intent':'ai','results':'results',
    'workload':'load','utilities':'setup','modules':'tools','operator':'agents'
}
# Registry category: page of the category, address of its parts, topic group, name in the menu. `miniperf plugin list --built-in` prints the parts.
categories={
    'executors':('executors','executor','engines','All engines'),
    'schedulers':('schedulers','scheduler','load','Schedulers'),
    'provisioners':('provisioners','provisioner','cloud','Provisioners'),
    'services':('services','service','tools','Services'),
    'monitorSources':('monitors','monitor','monitoring','Monitoring sources'),
    'reporters':('reporters','reporter','results','Reporters'),
    'aggregators':('aggregators','aggregator','results','Aggregators'),
    'readers':('readers','reader','results','Result readers'),
    'steps':('steps','step','data','Journey steps'),
    'transports':('transports','transport','data','Transports'),
    'dataSources':('data-sources','data-source','data','Data sources'),
    'extractors':('extractors','extractor','data','Extractors'),
    'checks':('checks','check','data','Response checks'),
    'sessionProviders':('sessions','session','browser','Browser sessions'),
    'inferenceProviders':('providers','provider','ai','AI providers'),
    'mcpTools':('mcp-tools','mcp','agents','MCP tools'),
}
# The registry names plugin parts. These ship too, under names the engine reads directly.
# Parts without a registry entry have no recording of their own.
unlisted={'executors':{'http','browser'},'monitorSources':{'local','graphite','server-agent'}}
synonyms={'final_stats'}

def modules(executors):
    """One page per built-in part and one page per category that lists every part with its YAML."""
    listed=json.loads(subprocess.check_output(['node','../dist/cli.js','plugin','list','--built-in','--json'],text=True))
    registry={}
    for row in listed:registry.setdefault(row['kind'],set()).add(row['id'].removeprefix('miniperf:'))
    if set(registry)!=set(categories):raise ValueError(f'Give each built-in category a page: {sorted(set(registry)^set(categories))}')
    for kind,(page,slug,group,label) in categories.items():
        folder=Path('ref/modules')/page
        texts={file.stem:file.read_text() for file in folder.glob('*.md')}
        if kind=='executors':texts={**{name:f'# {name} executor\n\n{text}\n' for name,text in executors.items()},**texts}
        expected=(registry[kind]-synonyms)|unlisted.get(kind,set())
        if set(texts)!=expected:
            raise ValueError(f'site/ref/modules/{page}: write a page for {sorted(expected-set(texts))}, remove {sorted(set(texts)-expected)}')
        overview=Path(f'ref/modules/{page}.md').read_text().rstrip()+'\n'
        for name,text in sorted(texts.items()):
            title,body=text.strip().split('\n',1)
            sample=re.search(r'```(?:yaml|json|sh)\n.*?```',body,re.S)
            if not sample:raise ValueError(f'site/ref/modules/{page}/{name}.md needs an example')
            summary=body.strip().split('\n\n')[0]
            overview+=f'\n## {name}\n\n{summary}\n\n{sample[0]}\n\n[Settings and limits of {name}](ref-{slug}-{name}.html)\n'
            yield kind,f'{slug}-{name}',group,text.rstrip()+f'\n\n[Compare all {page.replace("-"," ")}](ref-{page}.html)\n',name
        yield kind,page,group,overview,label

launch={
    'project':('Inspect or package a project. The project file defaults to `miniperf.yaml`. Fetching flows or adding a library can download files','miniperf project pack examples/performance/mixed-load/group.yaml --json'),
    'cloud':('Review the exact revision, region, bindings and cost before applying. A launch can generate billable traffic. Check an uncertain receipt using its original key','miniperf cloud --help'),
    'init':('Create a starter project','miniperf init --type api --output smoke.yaml'),
    'record':('Capture a browser journey','miniperf record http://127.0.0.1:41417/record --private --output new.yaml'),
    'doctor':('Check prerequisites and bindings','miniperf doctor examples/api/journey/forest.yaml --json'),
    'ai discover':('Find local agents','miniperf ai discover --json'),
    'ai probe':('Preview a provider capability check','miniperf ai probe --provider codex --check compile --json'),
    'project import-mcp':('Preview a workspace MCP import','miniperf project import-mcp examples/api/journey/stock.yaml --from warehouse.config.json --server warehouse --method lookup'),
    'project add-library':('Preview a pinned code library','miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA'),
    'project import-ai':('Convert indented instructions','miniperf project import-ai FILE --output new.yaml'),
    'project tools':('List project capabilities offline','miniperf project tools examples/api/journey/miniperf.yaml --json'),
    'plan compile run':('Inspect, compile and execute a journey','miniperf plan examples/api/journey/guidance.yaml --explain\nminiperf compile examples/api/journey/guidance.yaml\nminiperf run examples/api/journey/guidance.yaml --frozen --json')
}

def subcommand(items,name):
    anchor='cmd-'+name.replace(' ','-')
    items.append(entry('cli',anchor,name,'CLI','Commands',['miniperf '+name]))
    return anchor


def signatures(command,usage,items):
    """Keep indented notes with their signature and shared requirements above the list."""
    if command not in ('project','cloud'):
        return ['```text\n'+usage+'\n```']
    first_note='Required for all commands' if command=='cloud' else 'For external flows'
    calls,separator,notes=usage.partition('\n'+first_note)
    if not separator:raise ValueError('Check shared instructions in '+command+' --help')
    blocks=['```text\n'+first_note+notes+'\n```']
    # Two forms of one command share its heading.
    forms={}
    for block in re.split(r'\n(?=miniperf )',calls):
        forms.setdefault(re.match(r'miniperf ([a-z]+(?: [a-z][a-z-]*)+)',block)[1],[]).append(block.rstrip())
    for name,texts in forms.items():
        if name in inline:
            target='ref-cli.html#cmd-'+name.replace(' ','-')
            blocks.append(f'### [miniperf {name}]({target})')
        elif name in launch:
            blocks.append(f'### [miniperf {name}](ref-cli-{name.replace(" ","-")}.html)')
        else:
            blocks.append(f'### miniperf {name} {{#{subcommand(items,name)}}}')
        blocks.append('```text\n'+'\n\n'.join(texts)+'\n```')
    return blocks


def journey_descriptions(usage):
    """Keep each spelling and its wrapped notes together, in CLI help order."""
    forms={}
    # Two spaces start a new help row. More deeply indented lines continue it.
    for block in re.split(r'\n(?!   )',usage):
        if not block.startswith('  --'):continue
        line=re.sub(r'\n +(?=[A-Z])','. ',block)
        line=re.sub(r'\n +',' ',line)
        match=re.fullmatch(r'  (--([\w-]+)(?: \S+)?) +(\S.*)',line)
        if not match:raise ValueError('Unrecognized Journey option: '+line)
        signature,name,description=match.groups()
        forms.setdefault(name,[]).append((signature,description))
    result={}
    for name,variants in forms.items():
        result[name]=' '.join(
            (f'`{signature}` ' if ' ' in signature or len(variants)>1 else '')+description.rstrip('.')+'.'
            for signature,description in variants)
    return result


def shown_files(example):
    """The YAML files an example command reads, shown above it."""
    root=Path(__file__).resolve().parent.parent
    return ''.join(f'`{name}`\n\n```yaml\n{(root/name).read_text().rstrip()}\n```\n\n'
                   for name in dict.fromkeys(re.findall(r'[\w./-]+\.ya?ml',example)) if (root/name).is_file())


def flags(command,options,glossary,items):
    scope,example=launch[command]
    invocation='run' if command=='plan compile run' else command
    usage=subprocess.check_output(['node','../dist/cli.js',*invocation.split(),'--help'],text=True,timeout=30).strip()
    title='miniperf '+command.replace('plan compile run','plan, compile and run')
    body=[f'# {title}',scope+'. Long options accept one or two dashes unless noted.',
          '## Usage',shown_files(example)+'```sh\n'+example+'\n```']
    if command=='ai probe':
        choices=re.search(r'--check ([a-z|-]+)',usage)[1].split('|')
        glossary=glossary|{'check':'Required. Choose '+', '.join('`'+value+'`' for value in choices)+'.'}
    if command=='plan compile run':
        journey=journey_descriptions(usage)
        for phase in ('compile','runtime'):
            for name in ('api-key-env','api-key-header','endpoint','model'):
                journey[phase+'-'+name]=glossary[name]+' Applies to '+phase+' only.'
        journey['frozen']+=' Optional switch. For a local run without an explicit executor, `MINIPERF_FROZEN=1` also enables it. A missing or stale required lock fails. [Review and recompile](guide-compilation.html) before retrying. Runtime steps still evaluate.'
        journey['runtime-budget']+=' An explicit journey driver uses the frozen decision limit and rejects this override.'
        journey['executor']+=' See [AI control exports](ref-cli.html#native-ai-control-exports) for engine requirements and a local example.'
        journey['strict-replay']+=' Refuses [AI flow control](ref-journey.html#ai-flow-control) and live assertions before traffic.'
        journey['secret']+=' In MiniPerf 0.1.1 or later, scope stored values with `miniperf secret set NAME --for PROJECT.yaml`. If `miniperf.yaml` is missing from the current directory, omitting `--for` grants access to every project.'
        saving=' To save new probes, use bare `--correlate` with `--save-recordings FILE`. Saving is incompatible with `--correlate FILE` and `--no-correlate`.'
        journey['correlate']+=(' On compile, the bare form takes no value and requires two dashes. It forces linking even for an existing lock. '
                               'Probes are off by default and send real GET and POST requests. Review the target, provider data sharing and costs first.'+saving)
        journey['save-recordings']+=saving+' Choose a new path. URLs and response data can remain in the file. [Review recording privacy](guide-correlation.html#review-traffic-and-data-sharing-before-compiling).'
        journey['no-correlate']=glossary['no-correlate']+' Omit both `--correlate` forms and `--save-recordings`. Compilation may still use a provider.'
        glossary=glossary|journey
        # Help rows that name no option are shown as printed.
        notes=[block for block in re.split(r'\n(?!   )',usage) if re.match(r'  [^ -]',block)]
        body.append('## Run notes\n\n```text\n'+'\n'.join(notes)+'\n```')
        usage='\n'.join(usage.splitlines()[:2])
        body.append(
            '## Native HTTP export\n\nFor a driverless API project, omit `driver` from the YAML. '
            'Use `miniperf plan api.yaml --executor k6` to count requests and runtime decisions. '
            'Use `miniperf compile api.yaml --executor k6 --output scripts` to create a new directory offline. '
            'Choose k6, jmeter, locust or gatling. Reuse HTTP steps with `use` and `with`. '
            'Inspect the expanded `reviewed.yaml` before running. Requests support scoped headers and a text or JSON payload for POST, PUT and DELETE. '
            'For a portable project, add `--portable`. JMeter, Locust and Gatling packages carry only resolved YAML steps. '
            'Use `run --executor` with explicit generated-code permission and a budget for live decisions.\n\n'
            'For an explicit journey driver, [freeze and export the AI control journey](ref-cli.html#native-ai-control-exports) '
            'with `compile --frozen` and use the frozen decision limit. '
            'See [Automatic correlation](guide-correlation.html) for recording comparison, AI review and approval. '
            'See [Export API tests](guide-native-api.html) for the runtime host and launch commands.')
        body.insert(3,'Start the library server in a separate terminal with `node examples/api/journey/server.mjs` before replay. Planning prints the intended workload. Compilation can write a lock or use a provider. Running sends traffic.')
    heading='## Command syntax'
    if ' ' in command and command!='plan compile run':
        heading+=f' {{#{subcommand(items,command)}}}'
    body.extend([heading,'Square brackets mark optional arguments. Use the options listed for your operation.'])
    body.extend(signatures(command,usage,items))
    body.append('## Options')
    body.append('Run `miniperf '+invocation+' --help` to check your installed version. Use one spelling per option. With an invalid value, correct the argument before retrying. [Check the exit code](ref-results.html#exit-codes-and-verdicts) before repeating a command that can write files or send traffic.')
    return '\n\n'.join(body+[option_table(command,options,glossary,items)])+'\n'


def entry(scope,anchor,title,fmt,topic,aliases=(),related=()):
    return dict(id=scope+'.'+anchor,anchor=anchor,title=title,format=fmt,topic=topic,
                aliases=list(aliases),related=list(related))

def document_entries(name,text):
    """Reuse the tool discovery headings and the SDK and recovery documentation."""
    items=[]
    if name=='agent-skill/references/tools.md':
        for tool in dict.fromkeys(re.findall(r'^### `(\w+)`$',text,re.M)):
            items.append(entry('mcp',tool,tool,'MCP','MCP tools',related=['guide.mcp']))
    elif name=='docs/schema-fields.md':
        for schema in re.findall(r'^## `([\w-]+)`$',text,re.M):
            items.append(entry('schema',schema,schema,'JSON Schema','Versioned schemas'))
    elif name=='docs/errors.md':
        for anchor,code in re.findall(r'<a id="(\w+)"></a>`(\w+)`',text):
            items.append(entry('error',anchor,code,'Error','Errors and recovery'))
    elif name=='packages/sdk/README.md':
        for key in ['hooks',*dict.fromkeys(re.findall(r'`contributions\.(\w+)`',text))]:
            anchor='sdk-'+key
            field='`hooks` contributions' if key=='hooks' else '`contributions.'+key+'`'
            text=text.replace(field,f'<a id="{anchor}"></a>'+field,1)
            items.append(entry('sdk',anchor,key,'SDK','Plugin contributions',['contributions.'+key],['guide.extending']))
    return text,items


def marker(anchor):
    return f'<a id="{anchor}"></a>'


def option_table(command,options,glossary,items,prefix=''):
    overrides={
        'connect':{'project':'Journey file to check for live connection requirements. Preview only. Omit `--allow`.'},
        'runtime serve':{
            'frozen':'Required. Verify the reviewed journey and lock before launch.',
            'allow-generated':'Required. Permit execution of the verified native export.',
            'runtime-provider':'Required. Approve an evaluator for this run. Saved defaults and free assertion access cannot authorize decisions.'},
        'browser serve':{'version':'Require this browser version.','lease':'Session duration. Without a lease, close manually with Ctrl+C.'},
        'flow extract':{'scenario':'Required scenario name.','steps':'Required inclusive step range, for example 2-4.','name':'Required name for the extracted flow.','write':'Apply the changes. Omit for a preview.'},
        'watch plan':{'executor':'Select an engine to plan. Watching never starts a run.'},
        'init':{
            'url':'Use an HTTP or HTTPS starting URL without credentials or sensitive parameters. Defaults to `http://localhost:3000/`. On a terminal, `init` asks first.',
            'output':'Choose a new .yaml or .yml file. Lock filenames are reserved.'},
        'record':{
            'output':'Required. Choose a new file. An existing path stops recording before the browser opens.',
            'browser':'Defaults to `chrome`. Also accepts `chromium`, `firefox`, `webkit`, `edge` and `msedge`.',
            'executable':'Use this local browser executable instead of the selected channel.',
            'private':'Replace all typed values with secret references. Otherwise ordinary input is saved.',
            'frame-origin':'Trust one child origin for cross-origin interactions. Otherwise they prevent saving.'},
        'ai probe':{
            'provider':'Required. Select a provider from `miniperf ai discover`.',
            'send':'Preview only by default. Allow synthetic requests that may incur charges.',
            'cost-per-request':'Nonnegative USD per provider request. Without a price, the cost is unknown.'},
        'project import-ai':{'output':'Required. Choose a new .yaml or .yml project file, excluding lock files.'},
        'project add-library':{
            'git':'Choose a Git URL with `--commit` or use `--library`.',
            'commit':'Required with `--git`. Pin the full commit SHA.',
            'path':'Optional subdirectory for Git only. Defaults to the repository root.',
            'revision':'Required with `--apply`. Use the revision shown in the preview.'},
        'project import-mcp':{
            'from':'Read a workspace JSON or TOML configuration. Defaults to `.mcp.json`.',
            'server':'Omit to list servers. Select one to preview an import.',
            'method':'With `--server`, supply 1 to 128 distinct methods.',
            'as':'Local namespace. Defaults to the server name.',
            'revision':'Required with `--apply`. Use the revision shown in the preview.'},
        'project tools':{'trust-tools':'Required with `--connect`. Connecting can execute code or send configured headers.'},
        'project tools try':{
            'args':'Method arguments as a JSON object. Defaults to `{}`.',
            'trust-tools':'Required to execute the selected method. Review its effects before granting access.'},
        'project tools add':{
            'function':'Required. Expose a distinct method as `NAME[:PARAMETER,...]`.',
            'write':'Save the tool declaration. The default is a preview.'},
        'project':{
            'revision':'Confirm the SHA-256 from the preview before writing. With frozen inspection, optionally pin the revision.',
            'output':'With freeze or pack, specify a new destination and the reviewed revision together. Both are required for unpack. Report accepts a new file without a revision.',
            'scenario':'Required for flow commands. Optional for activate.',
            'only':'With pin-flows, select a single pinned dependency path.'},
        'cloud':{
            'key':'Required request ID for registration, compilation and run operations. Use 8 to 128 letters, digits, underscores or dashes. Reuse it for retries and receipt checks.',
            'name':'Required project name for every operation except sources.',
            'mode':'Choose `graceful` (default) or `kill` for cancellation. Forced stops can lose results.',
            'direction':'Sync compares by default. Choose `push` or `pull` to apply changes.',
            'expiry':'Choose `1day`, `2weeks` (default), `1month` or `1year` for a public link.',
            'output':'Required new project name for compile and compile-status, new review file for register, or new local directory for pull with `--apply`. For review, use only with `--apply`.',
            'workers':'For one region, supply 1 to 10,000 workers. Omit with `--regions`.',
            'seconds':'Required registration duration from 1 to 86,400 seconds. Runtime AI allows up to 86,398.',
            'max-decisions':'Required for runtime AI. Allow at least one decision per worker and at most 30 total.'}
    }
    descriptions=glossary|overrides.get(command,{})
    table=['| Option | Takes | Purpose |','| --- | --- | --- |']
    for name,row in sorted(options.items()):
        anchor=prefix+name
        flag='`--'+name+'`'
        aliases=[] if command=='browser serve' else ['-'+name]
        if 'short' in row:
            aliases.append('-'+row['short'])
            flag+=' or `-'+row['short']+'`'
        arg='Boolean switch' if row['type']=='boolean' else 'String'
        if row.get('multiple'):arg+=' · repeatable'
        description=descriptions[name]
        if 'default' in row and '(default)' not in description:
            description+=f' Defaults to `{row["default"]}`.'
        table.append(f'| {marker(anchor)}{flag} | {arg} | {description} |')
        items.append(entry('cli.'+command.replace(' ','.'),anchor,'--'+name,'CLI','miniperf '+command,aliases))
    return '\n'.join(table)


# Commands that share a manual reference page and have no separate recording.
inline={
    'ai use':('miniperf ai use --show','Save a provider with `miniperf ai use PROVIDER`.'),
    'runtime serve':('miniperf runtime serve --frozen journey.yaml --export DIR --runtime-provider NAME --allow-generated','[Run a reviewed export](#native-ai-control-exports) once. A live provider may incur charges.'),
    'browser serve':('miniperf browser serve NAME','Starts a local browser. Keep its endpoint private. Close with Ctrl+C.'),
    'connect':('miniperf connect connect.yaml','Review the preview before exposing any capability.'),
    'check':('miniperf check miniperf.yaml','Fix the first diagnostic at its reported line and column.'),
    'watch plan':('miniperf watch plan miniperf.yaml','Without plan, watch checks the project and accepts only --json.'),
    'flow extract':('miniperf flow extract miniperf.yaml --scenario NAME --steps 2-4 --name FLOW','Review the preview before writing.'),
    'project tools try':('miniperf project tools try NAMESPACE.METHOD --args JSON --trust-tools','Runs real code. Inspect the method first.'),
    'project tools add':('miniperf project tools add NAMESPACE --module FILE --function NAME','Select one source. Review before writing.')
}


def manual_flags(key,source,items):
    """Anchor handwritten option tables for parsers that don't use parseArgs."""
    topics={'Inspect saved results':'miniperf inspect','Serve MCP over stdio':'miniperf mcp',
            'Author and diagnose':'miniperf assistant'}
    scope=''
    lines=source.splitlines()
    seen=set()
    for pos,line in enumerate(lines):
        if line.startswith('## '):scope=line[3:]
        if line.startswith('### miniperf '):
            scope=line[4:]
            command=scope.removeprefix('miniperf ')
            if ' ' in command:
                lines[pos]+=f' {{#{subcommand(items,command)}}}'
        if not line.startswith('| `') or scope=='Choose a command':continue
        row=line.split('|')
        field=row[1]
        topic=topics.get(scope,scope)
        if scope=='Additional command options' or field.startswith(' `assistant '):
            command=re.match(r' `([a-z]+(?: [a-z]+)*)',field)[1]
            if ' ' in command:lines[pos]=line.replace('| ', '| '+marker(subcommand(items,command)),1)
            if scope!='Additional command options':continue
            topic='miniperf '+command
            field=row[2]
        if key=='utilities' and not field.strip().startswith('`--'):field=row[2]
        for name in re.findall(r'(?<![\w-])--([\w-]+)',field):
            if (topic,name) in seen:continue
            seen.add((topic,name))
            short=re.findall(r'`(-[a-z])(?: |`)',line)
            aliases=[] if name in ('for','any-project','allow-unsigned-plugin') else ['-'+name]
            anchor='option-'+re.sub('[^a-z0-9]+','-',topic.lower())+'-'+name
            items.append(entry(key,anchor,'--'+name,'CLI',topic,aliases+short))
            spelling='`--'+name
            lines[pos]=lines[pos].replace(spelling,marker(anchor)+spelling,1)
    return '\n'.join(lines)+'\n'


def commands(data,glossary):
    root=Path('ref/cli.md').read_text()
    items=[]
    root=manual_flags('cli',root,items)
    for alias in data['builtinAliases']:
        token=f'`-{alias}`'
        assert token in root,alias
        anchor='preset-'+alias
        root=root.replace('| '+token+' |','| '+marker(anchor)+token+' |',1)
        items.append(entry('cli',anchor,'--'+alias,'CLI','Workload presets',['-'+alias]))
    links={'plan':'cli-plan-compile-run','compile':'cli-plan-compile-run','run':'cli-plan-compile-run',
           'monitor':'modules#offline-monitor-replay','inspect':'operator#inspect-saved-results',
           'assistant':'operator#author-and-diagnose','mcp':'operator#serve-mcp-over-stdio',
           'sdk':'operator#plugin-commands-and-sdk','tool':'operator#plugin-commands-and-sdk'}
    for name in re.findall(r'^\| `miniperf (\w+)` \|',root,re.M):
        anchor='command-'+name
        command='miniperf '+name
        token='`'+command+'`'
        target=links.get(name)
        if name in data['registry'] and name not in inline:target='cli-'+name
        if name in inline:token='['+token+'](#cmd-'+name+')'
        if name.endswith('2yaml'):
            target='utilities#'+name
            token='`'+name+'`'
        if target:
            page,sep,frag=target.partition('#')
            token=f'[{token}](ref-{page}.html{sep}{frag})'
        root=root.replace('| `'+command+'` |','| '+marker(anchor)+token+' |',1)
        items.append(entry('cli',anchor,name,'CLI','Commands',[command]))
    for command,(signature,detail) in inline.items():
        anchor=subcommand(items,command) if ' ' in command else 'cmd-'+command
        root+=f'\n## miniperf {command} {{#{anchor}}}\n\n`{signature}` · {detail}\n\n'
        root+=option_table(command,data['registry'][command],glossary,items,anchor+'-')+'\n'
    yield 'cli','setup',root,dict(entries=items)
    for command,options in data['registry'].items():
        if command in inline:continue
        items=[]
        text=flags(command,options,glossary,items)
        aliases=[command] if ' ' in command and command!='plan compile run' else []
        yield 'cli-'+command.replace(' ','-'),'setup',text,dict(entries=items,aliases=aliases)


def actions(key,text,data,items):
    browser=key=='browser'
    section='Navigation, tabs and frames' if browser else 'Control flow and conditions'
    guide='guide.selectors' if browser else 'guide.api-data'
    topic='Browser actions' if browser else 'Journey actions'
    start=text.index('## '+section)
    for name,alias in data['actions'].items():
        if (name in data['browserActions'])!=browser:continue
        # The first column holds the executable step, including grouped examples.
        match=re.search(r'^\| [^|\n]*?(`'+name+r'(?=[:`])[^\n`]*`)',text[start:],re.M)
        if not match:raise ValueError('Missing action example: '+name)
        alt=[] if name==alias else [alias]
        spelling=f' (also `{alias}`)' if alt and f'`{alias}`' not in text[start+match.end(1):].split('\n',1)[0] else ''
        text=text[:start+match.start(1)]+marker(name)+match[1]+spelling+text[start+match.end(1):]
        items.append(entry('journey.'+key,name,name,'Journey YAML',topic,
                           [*alt,*('step.'+n for n in [name,*alt])],[guide]))
    if key=='journey':
        for field,owners,heading in [('notEquals',['if','assert'],section),
                                     ('timeoutMs',['await','pop','barrier'],'Shared state and synchronization')]:
            at=text.index('`'+field+'`',text.index('## '+heading))
            aliases=[path for owner in owners for path in spelling_paths(owner+'.'+field)]
            anchor='key-'+field
            text=text[:at]+marker(anchor)+text[at:]
            items.append(entry('journey',anchor,field,'Journey YAML',heading,[*spelling_paths(field)[1:],*aliases]))
    return text


def schema_type(field):
    if isinstance(field,bool):return 'any type' if field else 'no additional items'
    if '$ref' in field:return field['$ref'].split('/')[-1]
    if 'prefixItems' in field:return 'list of '+', '.join(map(schema_type,field['prefixItems']))
    if 'enum' in field:return ' or '.join(f'`{v}`' for v in field['enum'])
    if 'const' in field:return f'`{field["const"]}`'
    for key in ('anyOf','oneOf'):
        if key in field:return ' or '.join(dict.fromkeys(map(schema_type,field[key])))
    value=field.get('type','See runtime rules')
    if value=='array' and 'items' in field:value+=' of '+schema_type(field['items'])
    if isinstance(value,list):value=' or '.join(value)
    for key,label in [('minimum','min'),('maximum','max'),('exclusiveMinimum','greater than'),
                      ('minLength','min length'),('maxLength','max length'),('minItems','min items'),('maxItems','max items')]:
        if key in field:value+=f', {label} {field[key]}'
    return value


def schema_fields(node,definitions,scopes,prefix='',visited=()):
    """Follow inline objects and unions. Named scopes own their own rows, even
    when many paths share a definition or a branch points back to steps."""
    if not isinstance(node,dict):return
    if '$ref' in node:
        ref=node['$ref'].split('/')[-1]
        if ref not in scopes and ref not in visited:
            yield from schema_fields(definitions[ref],definitions,scopes,prefix,(*visited,ref))
    for name,field in node.get('properties',{}).items():
        if '-' in name:continue
        kebab=re.sub(r'([a-z0-9])([A-Z])',r'\1-\2',name).lower()
        alt=kebab if kebab!=name and kebab in node['properties'] else ''
        required=name in node.get('required',[]) or any(
            alt and {name,alt}=={k for option in rule.get('anyOf',[]) for k in option.get('required',[])}
            for rule in node.get('allOf',[]))
        yield prefix+name,field,alt,required
        yield from schema_fields(field,definitions,scopes,prefix+name+'.',visited)
    for union in ('anyOf','oneOf','allOf','prefixItems'):
        for choice in node.get(union,[]):
            yield from schema_fields(choice,definitions,scopes,prefix,visited)
    if 'items' in node:
        yield from schema_fields(node['items'],definitions,scopes,prefix,visited)
    if 'additionalProperties' in node:
        yield from schema_fields(node['additionalProperties'],definitions,scopes,prefix+'<name>.',visited)
    # A predicate selects a form. Only the two results declare its fields.
    # Visit the fallback first to preserve the existing entries for shared keys.
    for branch in ('else','then'):
        yield from schema_fields(node.get(branch),definitions,scopes,prefix,visited)


def schema_entries(key,text,schema,items,actions):
    """Attach the schema contract at the existing explanation, in its actual scope."""
    definitions=schema['$defs']
    # Editor descriptions can combine same-named browser and API actions.
    # Keep the native plan's restrictions scoped to the request.
    descriptions={
        'request.upload':'Send one multipart file part in a native API plan. Use POST, PUT or PATCH without `body`, `json` or a Content-Type header.',
        'request.upload.field':'Use a public form field name of up to 64 characters.',
        'request.upload.filename':'Use a filename of up to 128 characters without a directory.',
        'request.upload.contentType':'Defaults to `application/octet-stream`.',
        'request.upload.content':'Provide 1 to 32,768 bytes of literal public text.'
    }
    scopes={
        'journey':[
            ('project',schema,'Project and scenario keys'),
            ('scenario',definitions['scenario'],'Project and scenario keys'),
            ('execution',definitions['execution'],'Execution and pacing'),
            ('step',definitions['step'],'Control flow and conditions'),
            ('tool',definitions['tool'],'Tool declarations and calls'),
            ('hook',definitions['hook'],'Lifecycle hooks'),
            ('projectHooks',definitions['projectHooks'],'Lifecycle hooks'),
            ('localHooks',definitions['localHooks'],'Lifecycle hooks'),
            ('loopHooks',definitions['loopHooks'],'Lifecycle hooks')],
        'browser':[('browser',definitions['browser'],'Browser selection and options')],
        'intent':[('ai',definitions['ai'],'Step syntax')]
    }
    named={scope for group in scopes.values() for scope,_,_ in group}
    known={item['title'] for item in items}
    details=[]
    alts={}
    for scope,node,heading in scopes[key]:
        start=text.index('## '+heading)
        end=text.find('\n## ',start)
        if end<0:end=len(text)
        section=text[start:end]
        hook_keys=[]
        for relative,field,kebab,required in schema_fields(node,definitions,named):
            if scope=='step' and relative in actions:continue
            nested='.' in relative
            name=relative.split('.')[-1]
            path=relative if scope=='project' or (scope=='step' and nested and relative.split('.')[0] in actions) else scope+'.'+relative
            if path in known or (scope=='project' and path.startswith(('execution.','ai.'))):continue
            known.add(path)
            alts[path]=kebab
            anchor='field-'+path.replace('<name>','name').replace('.','-')
            aliases=[path.removesuffix(name)+kebab] if kebab else []
            if path.startswith('ai.compiled.scriptEval.') or (scope=='step' and nested and relative.split('.')[0] in actions):
                aliases.extend(spelling_paths(path)[1:])
            if path=='step.until.ai':aliases.append('until.ai')
            # A kebab-aliased parent object also accepts the kebab spelling of its children's paths.
            parts=path.split('.')
            if len(parts)>1:
                variants=product(*[[p,alts['.'.join(parts[:i+1])]] if alts.get('.'.join(parts[:i+1])) else [p] for i,p in enumerate(parts)])
                aliases.extend('.'.join(v) for v in variants)
                aliases[:]=[a for a in dict.fromkeys(aliases) if a!=path]
            if path!=name and name not in actions:aliases.extend([name,kebab] if kebab else [name])
            if path.startswith('mcp.servers.<name>.'):
                aliases.extend('server.'+n for n in (name,kebab) if n)
            items.append(entry('journey.field',anchor,path,'Journey YAML',heading,aliases,['ref.'+key]))
            token='`'+name+'`'
            # Avoid matching an unrelated example or a word inside a code block.
            match=re.search(r'^\| [^|\n]*?('+re.escape(token)+r')',section,re.M)
            spelling=' or `'+kebab+'`' if kebab else ''
            if scope.endswith('Hooks'):
                hook_keys.append(marker(anchor)+token+spelling)
            elif match and not nested and scope!='step':
                a,b=match.span(1)
                if spelling in section[b:section.find('\n',b)]:spelling=''
                section=section[:a]+marker(anchor)+token+spelling+section[b:]
            else:
                requirement='Required in this form' if required else 'Optional'
                if scope=='step' and not nested:requirement='Depends on the action'
                if path.startswith('ai.compiled.') and path.count('.')==2:requirement='Depends on the compiled action'
                description=descriptions.get(path,field.get('description',''))
                details.append(f'| {marker(anchor)}`{path}`{spelling} | {schema_type(field)} | {requirement}. {description} |')
        if hook_keys:
            label={'projectHooks':'Project','localHooks':'Local scope','loopHooks':'Loop'}[scope]
            section+='\n**'+label+' event keys** · '+', '.join(hook_keys)+'\n'
        text=text[:start]+section+text[end:]
    if details:
        text+='\n## Additional schema fields\n\nUse the [Journey schema](docs-schemas.html) for the complete validation rules. Dots show nesting. Replace `<name>` with your own key. Requirements apply within the chosen form. A field without a stated default has no documented default here.\n\n| Field | Type | Requirement |\n| --- | --- | --- |\n'+'\n'.join(details)+'\n'
    return text


def vocabulary(text,words,items,scope,fmt,topic,section):
    start=text.index('## '+section)
    for word in words:
        anchor=scope+'-'+word
        token='`'+word+'`'
        begin=text.index('## Provisioning') if scope=='module' and word=='local' else start
        at=text.index(token,begin)
        text=text[:at]+marker(anchor)+text[at:]
        items.append(entry(scope,anchor,word,fmt,topic))
    return text


def workload_entries(texts,data,items):
    """Prefer a defining table row, then a scoped note. Skip fenced examples."""
    grammars=data['workload']
    positions={}
    for key in ('workload','modules'):
        code=False
        column=1
        for i,line in enumerate(texts[key].splitlines()):
            if line.startswith('```'):code=not code
            if code:continue
            if not line.startswith('| '):column=1
            if line.startswith('| Location | Field |'):column=2
            for match in re.finditer(r'`([\w.-]+)(?=[:`])',line):
                field=match[1]
                priority=0 if line.startswith('| ') and line[:match.start()].count('|')==column else 1
                positions.setdefault(field,[]).append((priority,key,i,match.start()))
                if column==2 and priority==0:
                    owner=line.split('|')[1].strip().strip('`')
                    if owner=='Request':owner='requests'
                    positions.setdefault(owner+'.'+field,[]).append((priority,key,i,match.start()))
    inserts={}
    for name,info in grammars.items():
        alternate=info['alternate']
        title=alternate if '-' in name else name
        aliases=[] if name==alternate else [name if title!=name else alternate]
        if '.' in name:aliases.append(name.split('.')[-1])
        if info['paths']==['modules.'+name] and name in data['registered']:continue
        matches=[pos for k in (name,alternate) for pos in positions.get(k,[])]
        if not matches:raise ValueError('Missing workload field: '+name)
        # Prefer the declared spelling when two owners reverse the alias pair.
        preferred=name if alternate in grammars else title
        _,key,line,at=min(matches,key=lambda p:(p[0],p[1]!='workload',p not in positions.get(preferred,[]),p[2]))
        for path in info['paths']:
            if '.' in path:
                aliases.append(path)
                if path.startswith('scenarios.<name>.'):
                    suffix=path.removeprefix('scenarios.<name>.').removeprefix('requests.')
                    if '.' in suffix:aliases.append(suffix)
        if name=='execution':aliases.append('Workload execution')
        anchor=title.replace('.','-') if alternate not in grammars or name==alternate or '-' in name else 'module-'+title
        inserts.setdefault((key,line),[]).append((at,marker(anchor)))
        items[key].append(entry('workload',anchor,title,'Workload YAML','Workload fields',dict.fromkeys(a for a in aliases if a!=title),['guide.performance']))
    for key in ('workload','modules'):
        lines=texts[key].splitlines()
        for (page,index),markers in inserts.items():
            if page!=key:continue
            for at,html in sorted(markers,reverse=True):
                lines[index]=lines[index][:at]+html+lines[index][at:]
        texts[key]='\n'.join(lines)+'\n'


def spelling_paths(path):
    """Only for positions known to accept both styles, never literal map keys."""
    parts=[]
    for name in path.split('.'):
        kebab=re.sub(r'([a-z0-9])([A-Z])',r'\1-\2',name).lower()
        parts.append([name,kebab] if name!=kebab else [name])
    return ['.'.join(segments) for segments in product(*parts)]


def manual_fields(key,text,items,fmt):
    # Some single-word keys have no alternate spelling and therefore do not
    # appear in the workload spelling grammar. Their table defines the context.
    tables={
        'journey':{'Datasets and allocation':'dataset','HTTP request keys':'request',
                   'API assertions, extraction and saved responses':'request',
                   'Fields in AI conditions':''},
        'browser':{'Browser action options':''},
        'workload':{'Top-level keys':'','Run settings':'settings','Execution fields':'execution',
                    'Scenario fields':'scenario','HTTP request fields':'request',
                    'Generated JMeter HTTP assertions':'assert'},
        'modules':{'Monitoring criteria':'criteria','Monitor templates':'template',
                   'Aggregation and pass criteria':'passfail'}
    }
    lines=text.splitlines()
    heading=''
    seen=set()
    for pos,line in enumerate(lines):
        if line.startswith('##'):heading=line.lstrip('# ')
        if heading not in tables[key] or not line.startswith('| '):continue
        field=line.split('|')[1]
        if not field.strip().startswith(('`','<a id=')):continue
        if heading=='Execution fields' and field.strip().startswith('`remote-'):continue
        field=re.sub(r'<a id="[^"]+"></a>`[\w.-]+`(?: or `[\w.-]+`)?','',field)
        scope=tables[key][heading]
        for name in re.findall(r'`([a-z][\w.-]*)`',field):
            path=scope+'.'+name if scope else name
            if name=='assume-success':continue
            if path in seen:continue
            seen.add(path)
            anchor='key-'+path.replace('.','-')
            lines[pos]=lines[pos].replace('`'+name+'`',marker(anchor)+'`'+name+'`',1)
            aliases=[name] if scope else []
            if scope=='scenario':aliases.extend(['scenarios.<name>.'+name,'execution.scenario.'+name])
            if key in ('journey','browser') or name in ('assumeSuccess','masterPublishUrl'):
                aliases.extend(spelling_paths(path)[1:])
                aliases.extend(spelling_paths(name.split('.')[-1]))
            if name=='assertJsonpath.expectedValue':
                for protocol in ('websocket','grpc'):aliases.extend(spelling_paths(protocol+'.'+name))
            if name=='masterPublishUrl':aliases.extend(['master_publish_url','settings.master_publish_url'])
            items.append(entry(key,anchor,path,fmt,heading,dict.fromkeys(aliases)))
    return '\n'.join(lines)+'\n'


def references(*,include_commands=True):
    data=json.loads(subprocess.check_output(['node','options.mjs'],text=True))
    glossary=json.loads(Path('ref/options.json').read_text())
    matrix=json.loads(Path('../docs/feature-matrix.json').read_text())['areas']
    schema=json.loads(Path('../schemas/journey-v1.schema.json').read_text())
    executors=json.loads(Path('ref/executors.json').read_text())
    registered={e for group in data['executors'].values() for e in group}
    data['registered']=registered
    if include_commands:yield from commands(data,glossary)
    texts={key:Path('ref/'+key+'.md').read_text() for key in sections}
    entries={key:[] for key in sections}
    workload_entries(texts,data,entries)
    for key,group in sections.items():
        text,items=texts[key],entries[key]
        meta={}
        if key in ('journey','browser','intent'):
            meta['format']='Journey YAML'
            if key in ('journey','browser'):text=manual_fields(key,text,items,meta['format'])
            text=schema_entries(key,text,schema,items,data['actions'])
        if key in ('journey','browser'):
            text=actions(key,text,data,items)
        if key=='intent':
            providers=re.findall(r'^\| `([a-z]+)` \|',text.split('| Provider | Compile and evaluate capability')[1].split('\n\n')[0],re.M)
            text=vocabulary(text,providers,items,'provider','CLI','AI providers','Provider selection and environment')
        if key=='results':
            for code in re.findall(r'^\| (\d+(?:, \d+)*) \|',text.split('## Exit codes and verdicts')[1],re.M):
                tags=''
                for value in code.split(', '):
                    anchor='exit-'+value
                    tags+=marker(anchor)
                    items.append(entry('result',anchor,'Exit '+value,'CLI','Exit codes'))
                text=text.replace('| '+code+' |','| '+tags+code+' |',1)
        if key=='journey':
            items.append(entry('journey','ai-flow-control','AI flow control','Journey YAML','Branching and loops'))
            text=vocabulary(text,data['pluginHookEvents'],items,'hook','SDK','Hook events','Plugin hook events')
        if key in ('workload','modules'):meta['format']='Workload YAML'
        if key=='modules':
            text=vocabulary(text,matrix['modules']['features'],items,'module','Workload YAML','Modules','Service settings')
        if key in ('operator','utilities'):text=manual_flags(key,text,items)
        if key in ('workload','modules'):
            text=manual_fields(key,text,items,meta['format'])
        for var in dict.fromkeys(re.findall(r'`((?:MINIPERF|MAXOPERF)_[A-Z_]+)`',text)):
            anchor='env-'+var
            text=text.replace('`'+var+'`',marker(anchor)+'`'+var+'`',1)
            items.append(entry(key,anchor,var,'Environment','Environment variables'))
        yield key,group,text,dict(entries=items,**meta)
    pages={page for page,*_ in categories.values()}
    for kind,key,group,text,name in modules(executors):
        modes=[]
        if key=='executor-k6':
            for mode in ('HTTP','browser'):
                modes.append(entry('executor','k6-'+mode.lower(),'k6 '+mode,'Workload YAML','k6 scripts',['k6/'+mode.lower()]))
        yield key,group,text,dict(label=name,aliases=[name,'miniperf:'+name] if key not in pages else [],entries=modes)
