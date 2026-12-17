"""Place verified terminal captures beside the operation they demonstrate."""
from pathlib import Path
import html
import hashlib,json
import re

# Search the rendered command blocks first. Some guides contain only prose.
guides = {
    'correlation': ('correlation','miniperf plan shop.yaml', 'Discover a changing ID from two visits'),
    'monitor-extension': ('monitor-extension', 'Verify the grant and the limit', 'Test a custom queue reader on both sides of the limit'),
    'import-results': ('import-results', 'miniperf -n -q import.yaml', 'Replay two saved JMeter samples offline'),
    'native-api': ('native-api', 'miniperf plan api.yaml', 'Export a single plan to all four native engines'),
    'install': ('version', '--version', 'Verify the installed version'),
    'installation': ('install-tools', '-install-tools', 'Check the configured k6 binary'),
    'start': ('replay-project', 'miniperf compile examples/journey/miniperf.yaml', 'Replay the compiled library journey'),
    'checkout': ('example-journey-checkout-yaml', 'plan examples', 'Review the checkout plan locally'),
    'compilation': ('compile-native', 'compile examples', 'Compile the reservation flow'),
    'ai': ('compile-project', 'compile', 'Compile five library steps'),
    'runtime': ('example-journey-free-runtime-yaml', 'free-runtime', 'Locate the runtime decision in the plan'),
    'forest': ('runtime-eval', 'forest.yaml', 'Run the visual check with a local pixel-checking fixture'),
    'selectors': ('example-journey-twins-yaml', 'locators', 'Plan repeated checks with fallback selectors'),
    'local-agents': ('cmd-ai-discover', 'ai discover', 'Discover installed agent commands'),
    'mcp': ('mcp-session', 'command -v miniperf', 'List project tools through MCP'),
    'agents': ('mcp-session', 'mcp', 'List project tools through MCP'),
    'api-data': ('run-state', 'state.yaml', 'Run four visits with two users'),
    'flows': ('guidance', '--show-guidance', 'Inspect inherited directives'),
    'performance': ('run-datasets', 'datasets.yaml', 'Run six visits with three readers'),
    'resize': ('example-journey-resize-yaml', 'resize.yaml', 'Review the load plan'),
    'controls': ('terminal-control', 'Observe the change', 'Raise k6 from one to two users'),
    'monitoring': ('example-monitoring-books-yaml', 'books.yaml', 'Run the monitored bookstore'),
    'cloud-monitoring': ('run-retry', 'retry.yaml', 'Run the local readiness check'),
    'results': ('example-checkout-run-yml', 'run.yml', 'See a failing checkout verdict'),
    'cloud-scale': ('example-mixed-load-group-yaml', 'project pack', 'Review the files before upload'),
    'cloud': ('upload-review', 'cloud', 'Review the local project files before upload'),
    'tunnels': ('example-journey-tunnel-yaml', 'tunnel.yaml', 'Review the tunnel plan locally'),
    'extension': ('sdk-check', 'sdk check', 'Check the stock plugin'),
    'services': ('example-extension-guard-yaml', 'guard.yaml', 'Run the stock service and executor'),
    'sdk': ('sdk-scaffold', 'sdk scaffold', 'Create a TypeScript plugin'),
}
for engine in ('k6','jmeter','gatling','locust','playwright','selenium'):
    guides[engine] = ('example-load-lab-'+engine+'-yaml', engine+'.yaml', 'Run the local CSV test')

topics = dict(setup='installation',ai='compilation',browser='playwright',agents='local-agents',
              data='api-data',load='performance',engines='controls',monitoring='monitoring',
              results='results',cloud='cloud-scale',tools='extension')

captures=json.loads(Path('captures.json').read_text())

def verify_captures():
    files={p.stem:p for p in Path('assets').rglob('*.gif')}
    if set(files)!=set(captures):
        raise ValueError(f'Update terminal recording evidence for {set(files)^set(captures)}')
    for key,path in files.items():
        row=captures[key]
        for ext in ('gif','png'):
            if hashlib.sha256(path.with_suffix('.'+ext).read_bytes()).hexdigest()!=row[ext]:
                raise ValueError('Unverified capture or poster: '+key)
        if key=='compile':
            if row.get('sequence')!=['example-journey-miniperf-yaml','compile-project','replay-project']:
                raise ValueError('Show plan, compilation and frozen replay on the homepage')
            continue
        command=row['command']
        if re.search(r'(?:^|\s)(?:--?help|-h|--?lint|help|lint)(?:\s|$)',command):
            raise ValueError('Record the operation instead of usage or lint: '+key)
        if key.startswith('terminal-') and row.get('interaction'):continue
        output=row['output'].strip()
        if not output or re.match(r'usage:|miniperf .*\[--',output,re.I) or row['exit']!={'example-checkout-run-yml':3,'monitor-lag':3,'monitor-extension':3,'native-verdict':1}.get(key,0):
            raise ValueError('Missing command outcome: '+key)
        if key.startswith('cmd-') and 'miniperf '+key[4:].replace('-',' ',1) not in command:
            raise ValueError('Wrong command for '+key)
        if key.startswith('executor-') and (key[9:]+'.yaml' not in command or 'miniperf -n' not in command):
            raise ValueError('Run the actual executor for '+key)
verify_captures()

def clip(key,caption):
    if key=='example-journey-stock-yaml':key='cmd-project-import-mcp'
    for suffix in ('.gif','.png'):
        if not Path('assets/tours/'+key+suffix).is_file():
            raise ValueError('Missing terminal capture for '+key)
    base='../assets/tours/'+key
    caption=html.escape(caption)
    width,height=(1010,468) if key=='terminal-control' else captures[key].get('size',(1146,438))
    row=captures[key]
    transcript=''
    if 'output' in row:
        command=html.escape(row['command'])
        output=html.escape(row['output'])
        transcript=(f'<details class="transcript"><summary>Command and output · exit {row["exit"]}</summary>'
                    f'<pre><code class="language-bash">{command}</code></pre>'
                    f'<pre><code class="language-text">{output}</code></pre></details>')
    return (f'<figure><img alt="{caption}" width="{width}" height="{height}" data-motion="{base}" src="{base}.png">'
            f'<figcaption>{caption} <a href="{base}.gif">GIF</a> <button class="toggle">Play</button></figcaption>{transcript}</figure>')

HERO_SERVER='node examples/hero/checkout-server.mjs'
HERO_CMDS='export AI_ENDPOINT=https://openrouter.ai/api/v1\nexport AI_MODEL=openai/gpt-4o\nexport AI_API_KEY=your-api-key\nminiperf run examples/hero/checkout-ramp.yaml\nminiperf run examples/hero/checkout-ai.yaml --frozen \\\n  --runtime-provider byo \\\n  --runtime-model "$AI_MODEL" \\\n  --runtime-endpoint "$AI_ENDPOINT" \\\n  --runtime-api-key-env AI_API_KEY'
HERO_CAPTION='Recording: 25 users start over 20 seconds against a local checkout. A user stops after a failed step, so at most 11 are active at once. In the AI-guided part, the guidance panel is added to the recording, and the run was paused with <code>--break</code> before each line. The photo check is answered by GPT-4o, a hosted vision model, through OpenRouter.'
def hero_text():
    block=lambda text:('<div class="code"><button data-copy="">Copy</button><pre><code class="language-bash">'
                       +html.escape(text)+'</code></pre></div>')
    return ('<p>To run what the recording shows, install MiniPerf as in step 1 and clone the <a href="https://github.com/MaxoPerf/miniperf">repository</a>. Start the local checkout on 127.0.0.1:8794 in one terminal and leave it running:</p>'+block(HERO_SERVER)
            +'<p>In a second terminal, run the load test (it ends FAILED on purpose, because the checkout returns errors), then the AI-guided test. The AI test needs Chrome and a vision model. AI_ENDPOINT is the HTTPS base URL of an OpenAI-compatible API, AI_MODEL a model that reads images and AI_API_KEY your key for it. The first two values below are the ones used in the recording:</p>'+block(HERO_CMDS)
            +'<p>checkout-ai.yaml runs against the public demo store <a href="https://demo.maxoperf.com">https://demo.maxoperf.com</a>. Each run keeps its dashboard open at the end. Press <code>q</code> when it finishes.</p>')

ALT='Recording: a ramping checkout load test with errors in the terminal UI, then an AI-guided checkout in a real browser with the guidance line being run highlighted (the photo check is answered by a hosted vision model, GPT-4o through OpenRouter)'
def hero_clip(root):
    a=root+'assets/tours/hero'
    return (f'<figure class="hero-clip"><video controls muted loop playsinline preload="metadata" width="1280" height="720" poster="{a}.png" aria-label="{ALT}">'
            f'<source src="{a}.webm" type="video/webm"><source src="{a}.mp4" type="video/mp4"><img src="{a}.gif" width="1280" height="720" alt="{ALT}"></video><figcaption>{HERO_CAPTION} <a href="{a}.mp4">Full-size MP4</a></figcaption></figure>')

def inline(body,key):
    if key=='start':
        body=body.replace('<!--hero-->',hero_clip('../'))
    if key=='import-results':
        body=insert(body,'import-formats','miniperf inspect --formats --plain',captures['import-formats']['caption'])
        body=insert(body,'import-locust','miniperf inspect locust-results',captures['import-locust']['caption'])
    if key=='correlation':
        body=insert(body,'correlation-run','miniperf run reviewed/api.yaml',captures['correlation-run']['caption'])
    if key=='mcp':
        body=insert(body,'mcp-api','rpc.jsonl | jq',captures['mcp-api']['caption'])
    if key=='monitoring':
        body=insert(body,'monitor-lag','QUEUE_LAG_MS=1001',captures['monitor-lag']['caption'])
    if key=='native-api':
        body=insert(body,'native-verdict','STOCK=late node',captures['native-verdict']['caption'])
    return insert(body,*guides[key],key)

def insert(body,recording,needle,caption,key=''):
    blocks=list(re.finditer(r'<pre\b.*?</pre>',body,re.S))
    match=next((m for m in blocks if needle in html.unescape(re.sub('<[^>]+>', '', m[0]))),None)
    if not match:
        match=next((m for m in re.finditer(r'<(?:p|h2|h3)\b.*?</(?:p|h2|h3)>',body,re.S) if needle in m[0]),None)
    if not match:
        raise ValueError(f'Find a related step for {key} ({needle})')
    end=match.end()
    if body.startswith('</div>',end):end+=len('</div>')
    if key=='controls':end=body.index('</p>',end)+4
    return body[:end]+clip(recording,caption)+body[end:]

def lookup(body,key):
    if key=='modules':
        body=insert(body,'monitor-lag','Monitoring criteria',captures['monitor-lag']['caption'])
    if key.startswith('executor-'):
        engine=key[9:]
        recording='example-load-lab-'+engine+'-yaml' if engine in ('k6','jmeter','locust','gatling') else key
        caption=captures[recording]['caption']
        if engine.startswith('remote-'):caption='Loopback worker · '+caption
    elif key=='cli' or key.startswith('cli-'):
        recording='cmd-'+(key[4:] or 'root')
        if key=='cli-plan-compile-run':
            end=body.index('</pre>')+len('</pre>')
            return body[:end]+clip('compile-project',captures['compile-project']['caption'])+clip('replay-project',captures['replay-project']['caption'])+body[end:]
        recording={'cmd-root':'example-load-lab-k6-yaml','cmd-project':'example-mixed-load-group-yaml'}.get(recording,recording)
        caption=captures[recording]['caption']
    else:
        recording,caption={
            'journey':('run-state','Example · Run a stateful API journey'),
            'intent':('compile-native','Example · Compile a CSS action in a flow'),
            'browser':('example-journey-twins-yaml','Example · Plan two browser assertions'),
            'workload':('example-load-lab-jmeter-yaml','Example · Run the JMeter CSV lab'),
            'modules':('example-monitoring-books-yaml','Example · Collect bookstore metrics'),
            'results':('example-checkout-run-yml','Example · Reproduce a failed assertion'),
            'operator':('mcp-session','List project tools through MCP'),
            'utilities':('convert-jmx','Convert the Books JMX file'),
        }[key]
    start=body.index('Serve MCP over stdio') if key=='operator' else body.index('Monitoring sources') if key=='modules' else 0
    boundary='</table>' if key in ('modules','utilities') else '</pre>'
    end=body.index(boundary,start)+len(boundary)
    return body[:end]+clip(recording,caption)+body[end:]
