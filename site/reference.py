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
    'doctor':('Check prerequisites and bindings','miniperf doctor examples/journey/forest.yaml --json'),
    'ai discover':('Find local agents','miniperf ai discover --json'),
    'ai probe':('Preview a provider capability check','miniperf ai probe --provider codex --check compile --json'),
    'project import-mcp':('Preview a workspace MCP import','miniperf project import-mcp examples/journey/stock.yaml --from warehouse.config.json --server warehouse --method lookup'),
    'project add-library':('Preview a pinned code library','miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA'),
    'project import-ai':('Convert indented instructions','miniperf project import-ai FILE --output new.yaml'),
    'project tools':('List project capabilities offline','miniperf project tools examples/journey/miniperf.yaml --json'),
    'plan compile run':('Inspect, compile and execute a journey','miniperf plan examples/journey/guidance.yaml --explain\nminiperf compile examples/journey/guidance.yaml\nminiperf run examples/journey/guidance.yaml --frozen --json')
}

def flags(command,options,glossary):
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
        body.insert(3,'Start the library server in a separate terminal with `node examples/journey/server.mjs` before replay. Planning prints the intended workload. Compilation can write a lock or use a provider. Running sends traffic.')
    if command=='cloud':
        body.insert(3,'Review the exact revision, region, bindings and cost before applying. A launch can generate billable traffic. Check an uncertain receipt using its original key.')
    table=['| Option | Takes | Purpose |','| --- | --- | --- |']
    for name,row in sorted(options.items()):
        flag='`--'+name+'`'+(' or `-'+row['short']+'`' if 'short' in row else '')
        arg='Switch' if row['type']=='boolean' else 'Value'
        if row.get('multiple'):arg+=' · repeatable'
        table.append(f'| {flag} | {arg} | {glossary[name]} |')
    return '\n\n'.join(body+['## Options','\n'.join(table)])+'\n'

def references():
    data=json.loads(subprocess.check_output(['node','options.mjs'],text=True))
    glossary=json.loads(Path('ref/options.json').read_text())
    source=Path('../src/journey/cli.ts').read_text()
    journey=dict(re.findall(r'^  --([a-z-]+)(?: [A-Z0-9/=]+)?  +(.+)$',source,re.M))
    for phase in ('compile','runtime'):
        for name in ('api-key-env','api-key-header','endpoint','model'):
            journey[phase+'-'+name]=glossary[name]+' Applies to '+phase+' only.'
    root=Path('ref/cli.md').read_text()
    for alias in data['builtinAliases']:
        assert f'`-{alias}`' in root,alias
    yield 'cli','setup',root
    for command,options in data['registry'].items():
        yield 'cli-'+command.replace(' ','-'),'setup',flags(command,options,glossary|journey if command=='plan compile run' else glossary)
    for name,group in sections.items():
        yield name,group,Path('ref/'+name+'.md').read_text()
    executors=json.loads(Path('ref/executors.json').read_text())
    registered={e for group in data['executors'].values() for e in group}
    assert registered==set(executors),registered.symmetric_difference(executors)
    for group,names in data['executors'].items():
        for name in names:
            yield 'executor-'+name,'engines',f'# {name} executor\n\n'+executors[name]
