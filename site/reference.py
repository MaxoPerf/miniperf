"""Generate lookup pages directly from the CLI declarations and runtime registries."""
import json,re,subprocess
from pathlib import Path

sections={
    'journey':'data','browser':'browser','intent':'ai','results':'results',
    'workload':'load','utilities':'setup','modules':'tools','operator':'agents'
}
launch={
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

def flags(command,options,glossary,items):
    if command in ('project','cloud'):
        source=Path('../src/journey/'+('exchange' if command=='project' else 'cloud')+'.ts').read_text()
        usage=source.split('const help=`',1)[1].split('`;',1)[0]
        scope='Offline project operations' if command=='project' else 'MaxoPerf project and run operations'
    else:
        scope,usage=launch[command]
    title='miniperf '+command.replace('plan compile run','plan, compile and run')
    body=[f'# {title}',scope+'. Use the flags listed in the signature for your operation. Long options accept one or two dashes.',
          '## Usage','```'+('text' if command in ('cloud','project') else 'sh')+'\n'+usage+'\n```']
    if command=='plan compile run':
        body.append('## Native HTTP export\n\nUse `miniperf plan api.yaml --executor k6` to count requests and runtime decisions. Use `miniperf compile api.yaml --executor k6 --output scripts` to create a new directory offline. Choose k6, jmeter, locust or gatling. Reuse HTTP steps with `use` and `with`. Inspect the expanded `reviewed.yaml` before running. Requests support scoped headers and a text or JSON payload for POST, PUT and DELETE. For a portable project, add `--portable`. JMeter, Locust and Gatling packages carry only resolved YAML steps. Use `run --executor` with explicit generated-code permission and a budget for live decisions. See [Automatic correlation](guide-correlation.html) for recording comparison, AI review and approval. See [Export API tests](guide-native-api.html) for the runtime host and launch commands.')
        body.insert(3,'Start the library server in a separate terminal with `node examples/api/journey/server.mjs` before replay. Planning prints the intended workload. Compilation can write a lock or use a provider. Running sends traffic.')
    if command=='cloud':
        body.insert(3,'Review the exact revision, region, bindings and cost before applying. A launch can generate billable traffic. Check an uncertain receipt using its original key.')
    if command=='plan compile run':
        glossary={**glossary,'frozen':glossary['frozen']+'. Optional switch. For a local run without an explicit executor, `MINIPERF_FROZEN=1` also enables it. A missing or stale required lock fails. [Review and recompile](guide-compilation.html) before retrying. Runtime steps still evaluate.'}
    body.append('## Options')
    body.append('Check `miniperf '+command.split()[0]+' --help` for the required combination of options. Use one spelling per option. With an invalid value, correct the argument before retrying. [Check the exit code](ref-results.html#exit-codes-and-verdicts) before repeating a command that can write files or send traffic.')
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
            items.append(entry('sdk',anchor,key,'SDK','Plugin contributions',['contributions.'+key],['guide.sdk']))
    return text,items


def marker(anchor):
    return f'<a id="{anchor}"></a>'


def option_table(command,options,glossary,items,prefix=''):
    overrides={
        'connect':{'project':'Journey file to check for live connection requirements. Preview only. Omit `--allow`.'},
        'browser serve':{'version':'Require this browser version.','lease':'Session duration. Without a lease, close manually with Ctrl+C.'},
        'flow extract':{'scenario':'Required scenario name.','steps':'Required inclusive step range, for example 2-4.','name':'Required name for the extracted flow.','write':'Apply the changes. Omit for a preview.'},
        'watch plan':{'executor':'Select an engine to plan. Watching never starts a run.'},
        'init':{'output':'Choose a new file. Defaults to miniperf.yaml.'},
        'project tools try':{'trust-tools':'Required to execute the selected method. Review its effects before granting access.'}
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
        table.append(f'| {marker(anchor)}{flag} | {arg} | {descriptions[name]} |')
        items.append(entry('cli.'+command.replace(' ','.'),anchor,'--'+name,'CLI','miniperf '+command,aliases))
    return '\n'.join(table)


# Commands that share a manual reference page and have no separate recording.
inline={
    'ai use':('miniperf ai use --show','Save a provider with `miniperf ai use PROVIDER`.'),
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
    scope=''
    lines=source.splitlines()
    seen=set()
    for pos,line in enumerate(lines):
        if line.startswith('## '):scope=line[3:]
        if not line.startswith('| `') or scope=='Choose a command':continue
        row=line.split('|')
        field=row[2] if key=='utilities' or scope=='Additional command options' else row[1]
        if key=='utilities' and not field.strip().startswith('`--'):continue
        if key=='operator' and scope=='Plugin commands and SDK':field=row[2]
        for name in re.findall(r'(?<![\w-])--([\w-]+)',field):
            if (scope,name) in seen:continue
            seen.add((scope,name))
            short=re.findall(r'`(-[a-z])(?: |`)',line)
            aliases=[] if name in ('for','any-project','allow-unsigned-plugin') else ['-'+name]
            anchor='option-'+re.sub('[^a-z]+','-',scope.lower())+'-'+name
            topic=row[1].strip(' `') if scope=='Additional command options' else scope
            items.append(entry(key,anchor,'--'+name,'CLI',topic,aliases+short))
            lines[pos]=lines[pos].replace('| ', '| '+marker(anchor),1)
    return '\n'.join(lines)+'\n'


def commands(data,glossary):
    source=Path('../src/journey/cli.ts').read_text()
    journey=dict(re.findall(r'^  --([a-z-]+)(?: [A-Z0-9/=]+)?  +(.+)$',source,re.M))
    for phase in ('compile','runtime'):
        for name in ('api-key-env','api-key-header','endpoint','model'):
            journey[phase+'-'+name]=glossary[name]+' Applies to '+phase+' only.'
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
        anchor='cmd-'+command.replace(' ','-')
        root+=f'\n## miniperf {command} {{#{anchor}}}\n\n`{signature}` · {detail}\n\n'
        root+=option_table(command,data['registry'][command],glossary,items,anchor+'-')+'\n'
        if ' ' in command:
            items.append(entry('cli',anchor,command,'CLI','Commands',['miniperf '+command]))
    yield 'cli','setup',root,dict(entries=items)
    for command,options in data['registry'].items():
        if command in inline:continue
        items=[]
        text=flags(command,options,glossary|journey if command=='plan compile run' else glossary,items)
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
        items.append(entry('journey.'+key,name,name,'Journey YAML',topic,alt,[guide]))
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
                      ('minLength','min length'),('minItems','min items'),('maxItems','max items')]:
        if key in field:value+=f', {label} {field[key]}'
    return value


def schema_entries(key,text,schema,items):
    """Attach the schema contract at the existing explanation, in its actual scope."""
    definitions=schema['$defs']
    scopes={
        'journey':[
            ('project',schema,'Project and scenario keys'),
            ('scenario',definitions['scenario'],'Project and scenario keys'),
            ('execution',definitions['execution'],'Execution and pacing'),
            ('tool',definitions['tool'],'Tool declarations and calls'),
            ('hook',definitions['hook'],'Lifecycle hooks'),
            ('projectHooks',definitions['projectHooks'],'Lifecycle hooks'),
            ('localHooks',definitions['localHooks'],'Lifecycle hooks'),
            ('loopHooks',definitions['loopHooks'],'Lifecycle hooks')],
        'browser':[('browser',definitions['browser']['anyOf'][1],'Browser selection and options')],
        'intent':[('ai',definitions['ai'],'Step syntax')]
    }
    details=[]
    for scope,node,heading in scopes[key]:
        start=text.index('## '+heading)
        end=text.find('\n## ',start)
        section=text[start:end]
        hook_keys=[]
        for name,field in node['properties'].items():
            if '-' in name:continue
            kebab=re.sub(r'([a-z0-9])([A-Z])',r'\1-\2',name).lower()
            alt=[kebab] if kebab!=name and kebab in node['properties'] else []
            path=name if scope=='project' else scope+'.'+name
            anchor='field-'+path.replace('.','-')
            entry_aliases=alt+([name,*[scope+'.'+k for k in alt]] if path!=name else [])
            items.append(entry('journey.field',anchor,path,'Journey YAML',heading,entry_aliases,['ref.'+key]))
            token='`'+name+'`'
            # Avoid matching an unrelated example or a word inside a code block.
            match=re.search(r'^\| [^|\n]*?('+re.escape(token)+r')',section,re.M)
            spelling=' or `'+kebab+'`' if alt else ''
            if scope.endswith('Hooks'):
                hook_keys.append(marker(anchor)+token+spelling)
            elif match:
                a,b=match.span(1)
                if spelling in section[b:section.find('\n',b)]:spelling=''
                section=section[:a]+marker(anchor)+token+spelling+section[b:]
            else:
                required='Required' if name in node.get('required',[]) else 'Optional'
                details.append(f'| {marker(anchor)}`{path}`{spelling} | {schema_type(field)} | {required}. {field.get("description","")} |')
        if hook_keys:
            label={'projectHooks':'Project','localHooks':'Local scope','loopHooks':'Loop'}[scope]
            section+='\n**'+label+' event keys** · '+', '.join(hook_keys)+'\n'
        text=text[:start]+section+text[end:]
    if details:
        text+='\n## Additional schema fields\n\nUse the [Journey schema](docs-schemas.html) for the complete validation rules. Omission depends on the selected source or mode. A field without a stated default has no documented default here.\n\n| Field | Type | Requirement |\n| --- | --- | --- |\n'+'\n'.join(details)+'\n'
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
        for i,line in enumerate(texts[key].splitlines()):
            if line.startswith('```'):code=not code
            if code:continue
            for match in re.finditer(r'`([\w.-]+)(?=[:`])',line):
                field=match[1]
                priority=0 if line.startswith('| ') and line[:match.start()].count('|')==1 else 1
                positions.setdefault(field,[]).append((priority,key,i,match.start()))
    inserts={}
    for name,info in grammars.items():
        alternate=info['alternate']
        title=alternate if '-' in name else name
        aliases=[] if name==alternate else [name if title!=name else alternate]
        if info['paths']==['modules.'+name] and name in data['registered']:continue
        matches=[pos for k in (name,alternate) for pos in positions.get(k,[])]
        if not matches:raise ValueError('Missing workload field: '+name)
        # Prefer the declared spelling when two owners reverse the alias pair.
        _,key,line,at=min(matches,key=lambda p:(p[0],p[1]!='workload',p not in positions.get(name,[]),p[2]))
        for path in info['paths']:
            if '.' in path:
                aliases.append(path)
                if title!=name:aliases.append(path.removesuffix(name)+title)
        if name=='execution':aliases.append('Workload execution')
        anchor=title if alternate not in grammars or name==alternate or '-' in name else 'module-'+title
        inserts.setdefault((key,line),[]).append((at,marker(anchor)))
        items[key].append(entry('workload',anchor,title,'Workload YAML','Workload fields',aliases,['guide.performance']))
    for key in ('workload','modules'):
        lines=texts[key].splitlines()
        for (page,index),markers in inserts.items():
            if page!=key:continue
            for at,html in sorted(markers,reverse=True):
                lines[index]=lines[index][:at]+html+lines[index][at:]
        texts[key]='\n'.join(lines)+'\n'


def manual_fields(key,text,items,fmt):
    # Some single-word keys have no alternate spelling and therefore do not
    # appear in the workload spelling grammar. Their table defines the context.
    tables={
        'journey':{'Datasets and allocation':'dataset','HTTP request keys':'request',
                   'API assertions, extraction and saved responses':'request'},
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
            if name in ('assertJsonpath','extractJsonpath','followRedirects','cookieTransfer','assumeSuccess','masterPublishUrl'):
                aliases.append(re.sub(r'([A-Z])',r'-\1',name).lower())
            if name=='masterPublishUrl':aliases.append('master_publish_url')
            items.append(entry(key,anchor,path,fmt,heading,aliases))
    return '\n'.join(lines)+'\n'


def references():
    data=json.loads(subprocess.check_output(['node','options.mjs'],text=True))
    glossary=json.loads(Path('ref/options.json').read_text())
    matrix=json.loads(Path('../docs/feature-matrix.json').read_text())['areas']
    schema=json.loads(Path('../schemas/journey-v1.schema.json').read_text())
    executors=json.loads(Path('ref/executors.json').read_text())
    registered={e for group in data['executors'].values() for e in group}
    assert registered==set(executors),registered.symmetric_difference(executors)
    data['registered']=registered
    yield from commands(data,glossary)
    texts={key:Path('ref/'+key+'.md').read_text() for key in sections}
    entries={key:[] for key in sections}
    workload_entries(texts,data,entries)
    for key,group in sections.items():
        text,items=texts[key],entries[key]
        meta={}
        if key in ('journey','browser','intent'):
            meta['format']='Journey YAML'
            text=schema_entries(key,text,schema,items)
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
            text=vocabulary(text,data['pluginHookEvents'],items,'hook','SDK','Hook events','Plugin hook events')
        if key in ('workload','modules'):meta['format']='Workload YAML'
        if key=='modules':
            text=vocabulary(text,matrix['modules']['features'],items,'module','Workload YAML','Modules','Service settings')
        if key in ('operator','utilities'):text=manual_flags(key,text,items)
        if key in ('journey','workload','modules'):
            text=manual_fields(key,text,items,meta['format'])
        for var in dict.fromkeys(re.findall(r'`((?:MINIPERF|MAXOPERF)_[A-Z_]+)`',text)):
            anchor='env-'+var
            text=text.replace('`'+var+'`',marker(anchor)+'`'+var+'`',1)
            items.append(entry(key,anchor,var,'Environment','Environment variables'))
        yield key,group,text,dict(entries=items,**meta)
    for group,names in data['executors'].items():
        for name in names:
            text=f'# {name} executor\n\n'+executors[name]
            text+='\n\nCheck [workload execution fields](ref-workload.html#execution-fields) and [compare engines](executors.html). Verify the engine prerequisites locally before requesting a managed run.\n'
            yield 'executor-'+name,'engines',text,dict(aliases=[name],format='Workload YAML',related=['ref.workload'])
