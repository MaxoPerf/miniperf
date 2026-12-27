"""Place verified terminal captures beside the operation they demonstrate."""
from pathlib import Path
import html
import hashlib,json
import re

captures=json.loads(Path('captures.json').read_text())

# Search the rendered command blocks first. Some guides contain only prose.
guides = {
    'engine-plugins': ('example-extensions-engine-plugin-journey-yaml', 'engine plugin example', 'The engine plugin example runs one part of every kind against its local shop, with no failed iteration.'),
    'extending': ('sdk-scaffold', 'miniperf sdk scaffold', 'Scaffold a TypeScript plugin, build it and run it'),
    'draft-instructions': ('cmd-project-import-ai', 'miniperf project import-ai', 'Five numbered lines become a draft, which then runs in Chrome.'),
    'record-browser': ('cmd-record', 'miniperf record', 'Chrome captured the visit and the Reserve book click as two YAML steps.'),
    'compile-review': ('example-journey-live-yaml', 'miniperf run examples/api/journey/live.yaml', 'Run live.yaml'),
    'coordinate-workers': ('example-journey-shared-workers-yaml', 'miniperf run examples/api/journey/shared-workers.yaml --frozen', 'Run shared-workers.yaml'),
    'agent-edits': ('mcp-session', 'miniperf mcp', 'A local MCP client lists the project tools exposed over standard input and output.'),
    'project-tools': ('cmd-project-tools', 'miniperf project tools', 'The offline catalog shows lookup accepts a SKU and requires warehouse version 1.0.0.'),
    'pace-users': ('example-journey-resize-yaml', 'miniperf run examples/api/journey/resize.yaml', 'Run resize.yaml'),
    'user-data': ('run-datasets', 'miniperf run examples/api/journey/datasets.yaml --json', 'Three readers make six visits using a new ticket each time. All six pass.'),
    'login-session': ('example-guided-session-transfer-yaml', 'cookieTransfer', 'A session cookie from an HTTP sign-in reaches the browser and returns with an API call.'),
    'browser-sessions': ('example-journey-browsers-yaml', 'miniperf run examples/api/journey/browsers.yaml', 'Run browsers.yaml'),
    'http-decisions': ('example-http-runtime-shop-yaml', 'miniperf compile examples/ai/http-runtime/shop.yaml', 'Compile the shop project locally before runtime evaluation'),
    'request-hooks': ('example-journey-loop-hooks-yaml', 'miniperf run examples/api/journey/loop-hooks.yaml --trust-tools', 'Run loop-hooks.yaml'),
    'protocols': ('run-retry', 'miniperf run examples/api/journey/retry.yaml --json', 'The local readiness check passes. The fixture returns HTTP 200 on the first attempt.'),
    'extract-values': ('example-journey-quoted-fields-yaml', 'miniperf run examples/api/journey/quoted-fields.yaml', 'Run quoted-fields.yaml'),
    'pack-requests': ('example-mixed-load-requests-yaml', 'miniperf project pack examples/performance/mixed-load/requests.yaml --json', 'Review the files and revision for requests.yaml'),
    'plan-workers': ('example-mixed-load-load-yaml', 'miniperf project pack examples/performance/mixed-load/load.yaml --json', 'Review the files and revision for load.yaml'),
    'exchange': ('upload-review', 'miniperf project pack examples/api/journey/miniperf.yaml --json', "Review the local project's file list before upload"),
    'launch': ('example-mixed-load-group-yaml', 'miniperf project pack examples/performance/mixed-load/group.yaml --json', 'Review the files and revision for group.yaml'),
    'bind-project': ('example-journey-mcp-tunnel-yaml', 'miniperf run examples/api/journey/mcp-tunnel.yaml --trust-tools --tunnel stock=STOCK', 'Run mcp-tunnel.yaml'),
    'approve-runtime': ('example-journey-managed-reservation-yaml', 'SITE=http://127.0.0.1:41417 READER=demo miniperf run examples/api/journey/managed-reservation.yaml --env SITE --env READER --runtime-provider maxoperf --runtime-endpoint http://127.0.0.1:3000', 'Run managed-reservation.yaml'),
    'pinned-flows': ('guidance', 'miniperf run examples/journey/guidance.yaml --frozen', 'Run guidance.yaml'),
    'frozen-replay': ('example-journey-reviewed-form-yaml', 'miniperf run examples/api/journey/reviewed-form.yaml', 'Run reviewed-form.yaml'),
    'choose-provider': ('example-journey-providers-yaml', 'miniperf run examples/journey/providers.yaml --runtime-provider local --runtime-model reader --runtime-endpoint http://127.0.0.1:8081/v1', 'Run providers.yaml'),
    'page-map': ('example-journey-named-twins-yaml', 'miniperf run examples/api/journey/named-twins.yaml', 'Run named-twins.yaml'),
    'loop-items': ('example-journey-counter-yaml', 'miniperf run examples/api/journey/counter.yaml --frozen --output counter-results', 'Run counter.yaml'),
    'first-api': ('example-api-first-run-books-yaml', 'miniperf run examples/api/first-run/books.yaml', 'One local Books request completes with zero failures.'),
    'correlation': ('correlation','miniperf plan shop.yaml', 'Discover a changing ID from two visits'),
    'monitor-extension': ('monitor-extension', 'Verify the grant and the limit', 'Test a custom queue reader on both sides of the limit'),
    'import-results': ('import-results', 'miniperf -n -q import.yaml', 'Replay two saved JMeter samples offline'),
    'native-api': ('native-api', 'miniperf plan api.yaml', 'Export a single plan to all four native engines'),
    'installation': ('install-tools', '-install-tools', 'Check the configured k6 binary'),
    'start': ('replay-project', 'miniperf compile examples/', 'Replay the compiled library journey'),
    'checkout': ('example-journey-checkout-yaml', 'plan examples', 'Run the checkout from its lock'),
    'compilation': ('compile-native', 'compile examples', 'Compile the reservation flow'),
    'runtime': ('example-journey-free-runtime-yaml', 'free-runtime', 'Locate the runtime decision in the plan'),
    'forest': ('runtime-eval', 'forest.yaml', 'Run the visual check with a local pixel-checking fixture'),
    'selectors': ('example-journey-twins-yaml', 'locators', 'Run repeated checks with fallback selectors'),
    'local-agents': ('cmd-ai-discover', 'ai discover', 'Discover installed agent commands'),
    'mcp': ('mcp-session', 'command -v miniperf', 'List project tools through MCP'),
    'api-data': ('run-state', 'state.yaml', 'Run four visits with two users'),
    'flows': ('guidance', '--show-guidance', 'Inspect inherited directives'),
    'performance': ('run-datasets', 'datasets.yaml', 'Run six visits with three readers'),
    'controls': ('terminal-control', 'Observe the change', 'Raise k6 from one to two users'),
    'monitoring': ('example-monitoring-books-yaml', 'books.yaml', 'Run the monitored bookstore'),
    'cloud-monitoring': ('run-retry', 'retry.yaml', 'Run the local readiness check'),
    'results': ('example-checkout-run-yml', 'run.yml', 'See a failing checkout verdict'),
    'cloud-scale': ('example-mixed-load-group-yaml', 'project pack', 'Review the files before upload'),
    'tunnels': ('example-journey-tunnel-yaml', 'tunnel.yaml', 'Run the request through the tunnel'),
    'extension': ('sdk-check', 'sdk check', 'Check the stock plugin'),
    'services': ('example-extension-guard-yaml', 'guard.yaml', 'Run the stock service and executor'),
}
# Pages that show more than one recording, or a recording that follows its section.
guides.update({
    'free-runtime': ('example-journey-free-runtime-yaml', 'miniperf plan examples/api/journey/free-runtime.yaml', 'Run free-runtime.yaml'),
    'agent-debugging': ('mcp-session', 'miniperf mcp', 'List project tools through MCP'),
    'agent-load': ('mcp-api', 'rpc.jsonl | jq', captures['mcp-api']['caption']),
    'monitor-criteria': ('monitor-lag', 'QUEUE_LAG_MS=1001', captures['monitor-lag']['caption']),
    'install-plugins': ('cmd-plugin-search', 'miniperf plugin search', captures['cmd-plugin-search']['caption']),
    'switch-modes': ('example-journey-twins-yaml', 'miniperf run examples/api/journey/twins.yaml', 'Run twins.yaml'),
})
for engine in ('k6','jmeter','gatling','locust','playwright','selenium'):
    guides[engine] = ('example-load-lab-'+engine+'-yaml', engine+'.yaml', 'Run the local CSV test')

topics = dict(setup='first-api',ai='compilation',browser='playwright',agents='project-tools',
              data='api-data',load='performance',engines='controls',monitoring='monitoring',
              results='results',cloud='cloud-scale',tools='extension',extending='extending')

old_paths=json.loads(Path('navigation.json').read_text())['moves']

# Every GIF shows the live dashboard of a real run; a command with nothing to run is a text row.
def verify_captures():
    text={key for key,row in captures.items() if row.get('view') not in ('dashboard','text')}
    if text:
        raise ValueError(f'Record the live dashboard of a run for {sorted(text)}')
    files={p.stem:p for p in Path('assets').rglob('*.gif')}
    recorded={key for key,row in captures.items() if row.get('view')!='text'}
    if set(files)!=recorded:
        raise ValueError(f'Update terminal recording evidence for {set(files)^recorded}')
    for key,row in captures.items():
        if key in files:
            for ext in ('gif','png'):
                if hashlib.sha256(files[key].with_suffix('.'+ext).read_bytes()).hexdigest()!=row[ext]:
                    raise ValueError('Unverified capture or poster: '+key)
        elif 'gif' in row or 'png' in row:
            raise ValueError('A text capture has no media: '+key)
        if key=='compile':
            if row.get('sequence')!=['example-journey-miniperf-yaml','compile-project','replay-project']:
                raise ValueError('Show plan, compilation and frozen replay on the homepage')
            continue
        command=row['command']
        if re.search(r'(?:^|\s)(?:--?help|-h|--?lint|help|lint)(?:\s|$)',command):
            raise ValueError('Record the operation instead of usage or lint: '+key)
        if key.startswith('terminal-') and row.get('interaction'):continue
        output=row['output'].strip()
        if not output or re.match(r'usage:|miniperf .*\[--',output,re.I) or row['exit']!={'example-hero-checkout-ramp-yaml':3,'example-checkout-run-yml':3,'monitor-lag':3,'monitor-extension':3,'native-verdict':1}.get(key,0):
            raise ValueError('Missing command outcome: '+key)
        if key.startswith('cmd-') and 'miniperf '+key[4:].replace('-',' ',1) not in command:
            raise ValueError('Wrong command for '+key)
        if key.startswith('executor-') and (key[9:]+'.yaml' not in command or 'miniperf ' not in command):
            raise ValueError('Run the actual executor for '+key)
verify_captures()

def clip(key,caption):
    if key=='example-journey-stock-yaml':key='cmd-project-import-mcp'
    row=captures.get(key,{})
    if row.get('view')=='text':   # nothing can run after this command: the page shows it with its output
        return (f'<figure class="text-capture" data-capture="{key}"><figcaption>{html.escape(caption)} · exit {row["exit"]}</figcaption>'
                f'<pre><code class="language-bash">{html.escape(row["command"])}</code></pre>'
                f'<pre><code class="language-text">{html.escape(row["output"])}</code></pre></figure>')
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
    if any(path+'/' in row.get('command','') for path in old_paths):
        caption='Original folder layout · '+caption
    return (f'<figure><img alt="{caption}" width="{width}" height="{height}" data-motion="{base}" src="{base}.png">'
            f'<figcaption>{caption} <a href="{base}.gif">GIF</a> <button class="toggle">Play</button></figcaption>{transcript}</figure>')

def show_commands(body):
    """A page shows the command each of its clips runs: add the ones its own code does not show."""
    def lines(text):return {' '.join(line.split()) for line in re.sub(r'\\\n',' ',text).split('\n') if line.strip()}
    code=re.sub(r'<details class="transcript">.*?</details>','',body,flags=re.S)
    shown=lines('\n'.join(html.unescape(re.sub(r'<[^>]+>','',block)) for block in re.findall(r'<pre[^>]*>(.*?)</pre>',code,re.S)))
    def add(figure):
        command=captures[Path(figure[2]).name]['command']
        if lines(command)<=shown or command in moved:return figure[0]
        return figure[0]+('<p>The recording runs:</p><pre><code class="language-bash">'+html.escape(command)+'</code></pre>')
    # A page that names the same file by a longer path shows the clip's own command instead, from that folder.
    moved=set()
    for name in re.findall(r'data-motion="([^"]+)"',body):
        command=captures[Path(name).name]['command']
        for line in shown-{command}:
            found=re.fullmatch(re.escape(command).replace('miniperf\\ ','miniperf ((?:[\\w.-]+/)+)',1),line)
            if found and html.escape(line) in body:
                body=body.replace(html.escape(line),'cd '+found[1].rstrip('/')+'\n'+html.escape(command))
                moved.add(command)
    return re.sub(r'<figure>((?!</figure>).)*?data-motion="([^"]+)".*?</figure>',add,body,flags=re.S)

HERO_SERVER='node examples/starter/hero/checkout-server.mjs'
HERO_CMDS='export AI_PROVIDER=local\nexport AI_MODEL=lake\nexport AI_ENDPOINT=http://127.0.0.1:41417/v1\nminiperf run examples/starter/hero/checkout-ramp.yaml\nminiperf run examples/starter/hero/checkout-ai.yaml --frozen --runtime-provider "$AI_PROVIDER" --runtime-model "$AI_MODEL" --runtime-endpoint "$AI_ENDPOINT" --break 1 --break 2 --break 3.1 --break 4 --break 5.1 --break 6'
HERO_CAPTION='Recording: 25 users start over 20 seconds against a local checkout. Because of the fail rule, a failed step counts as a failed sample and the user goes on. In the AI-guided part, the guidance panel is added to the recording, and the run was paused with <code>--break</code> before each line. The photo check is answered by a local scripted stand-in, not a model.'
def hero_text():
    block=lambda text:('<div class="code"><button data-copy="">Copy</button><pre><code class="language-bash">'
                       +html.escape(text)+'</code></pre></div>')
    return ('<p>To run what the recording shows, install MiniPerf and clone the <a href="https://github.com/MaxoPerf/miniperf">repository</a>. Start the local checkout on 127.0.0.1:8794 in one terminal and leave it running:</p>'+block(HERO_SERVER)
            +'<p>The recording has no AI model: a scripted stand-in answers the photo check. Start it in a second terminal and leave it running:</p>'+block('node site/record-inference.mjs')
            +'<p>In a third terminal, run the load test (it ends FAILED on purpose, because the checkout returns errors), then the AI-guided test, which needs Chrome. <code>--break</code> pauses before a line; press <code>c</code> to continue. To use your own vision model instead, set the three variables to its values and add <code>--runtime-api-key-env</code> with the name of the variable that holds your key.</p>'+block(HERO_CMDS)
            +'<p>checkout-ai.yaml runs against the public demo store <a href="https://demo.maxoperf.com">https://demo.maxoperf.com</a>. The load test keeps its dashboard open at the end: press <code>q</code>. The test with <code>--break</code> ends on a printed summary and its results path.</p>')

ALT='Recording: a ramping checkout load test with errors in the terminal UI, then an AI-guided checkout in a real browser with the guidance line being run highlighted (the photo check is answered by a local scripted stand-in)'
def hero_clip(root):
    a=root+'assets/tours/hero'
    return (f'<figure class="hero-clip"><video controls muted loop playsinline preload="metadata" width="1280" height="720" poster="{a}.png" aria-label="{ALT}">'
            f'<source src="{a}.webm" type="video/webm"><source src="{a}.mp4" type="video/mp4"><img src="{a}.gif" width="1280" height="720" alt="{ALT}"></video><figcaption>{HERO_CAPTION} <a href="{a}.mp4">Full-size MP4</a> · <a href="{a}.gif">GIF</a> · <a href="{a}.png">Still image</a></figcaption></figure>')

def inline(body,key):
    if key=='start':
        body=body.replace('<!--hero-->',hero_clip('../'))
    if key=='installation':
        body=insert(body,'version','--version','Verify the installed version')
    if key=='import-results':
        body=insert(body,'import-formats','miniperf inspect --formats --plain',captures['import-formats']['caption'])
        body=insert(body,'import-locust','miniperf inspect locust-results',captures['import-locust']['caption'])
    if key=='http-decisions':
        body=insert(body,'compiled-order-replay','miniperf run compiled-branch.yaml',captures['compiled-order-replay']['caption'])
        body=insert(body,'example-ai-flow-control-auto-yaml','miniperf compile auto.yaml',captures['example-ai-flow-control-auto-yaml']['caption'])
        body=insert(body,'example-ai-flow-control-visit-yaml','miniperf compile visit.yaml',captures['example-ai-flow-control-visit-yaml']['caption'])
        body=insert(body,'example-ai-flow-control-branch-yaml','miniperf run branch.yaml',captures['example-ai-flow-control-branch-yaml']['caption'])
    if key=='pace-users':
        body=insert(body,'run-cores','--cores 2',captures['run-cores']['caption'])
    if key=='correlation':
        body=insert(body,'correlation-run','miniperf run reviewed/api.yaml',captures['correlation-run']['caption'])
    if key=='native-api':
        body=insert(body,'native-verdict','STOCK=late node',captures['native-verdict']['caption'])
    if key=='install-plugins':
        for capture,needle in (('cmd-plugin-install','miniperf plugin install'),('cmd-plugin-list','miniperf plugin list')):
            body=insert(body,capture,needle,captures[capture]['caption'])
    return insert(body,*guides[key],key) if key in guides else body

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
    if key=='cli':
        for recording,needle in (
            ('native-control-export','miniperf compile --frozen journey.yaml --executor k6 --output scripts'),
            ('native-control-launch','miniperf runtime serve --frozen journey.yaml --export scripts'),
            ('example-load-lab-k6-yaml','miniperf inspect k6-out --plain'),
        ):
            body=insert(body,recording,needle,captures[recording]['caption'])
        return body
    if key=='modules':
        body=insert(body,'monitor-lag','Monitoring criteria',captures['monitor-lag']['caption'])
    if key.startswith('executor-'):
        engine=key[9:]
        recording='example-load-lab-'+engine+'-yaml' if engine in ('k6','jmeter','locust','gatling') else key
        caption=captures[recording]['caption']
        if engine.startswith('remote-'):caption='Loopback worker · '+caption
    elif key.startswith('cli-'):
        recording='cmd-'+key[4:]
        if key=='cli-plan-compile-run':
            end=body.index('</pre>')+len('</pre>')
            return body[:end]+clip('compile-project',captures['compile-project']['caption'])+clip('replay-project',captures['replay-project']['caption'])+body[end:]
        if recording=='cmd-project':recording='example-mixed-load-group-yaml'
        caption=captures[recording]['caption']
    else:
        recording,caption={
            'journey':('run-state','Example · Run a stateful API journey'),
            'intent':('compile-native','Example · Compile a CSS action in a flow'),
            'browser':('example-journey-twins-yaml','Example · Run two browser assertions'),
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
