"""Place verified terminal captures beside the operation they demonstrate."""
from pathlib import Path
import html
import re

# Search the rendered command blocks first. Some guides contain only prose.
guides = {
    'install': ('preview-version', '--version', 'Verify the installed version'),
    'installation': ('install-tools', '-install-tools', 'Check the configured k6 binary'),
    'start': ('replay-project', '--frozen', 'Replay the compiled library journey'),
    'checkout': ('example-journey-checkout-yaml', 'plan examples', 'Review the checkout plan locally'),
    'compilation': ('compile-native', 'compile examples', 'Compile the reservation flow'),
    'ai': ('compile-project', 'compile', 'Compile five library steps'),
    'runtime': ('example-journey-free-runtime-yaml', 'free-runtime', 'Locate the runtime decision in the plan'),
    'forest': ('example-journey-forest-yaml', 'forest.yaml', 'Review the visual check before execution'),
    'selectors': ('example-journey-twins-yaml', 'locators', 'Plan repeated checks with fallback selectors'),
    'local-agents': ('discover', 'ai discover', 'Discover installed agent commands'),
    'mcp': ('mcp-help', 'mcp --help', 'Inspect local MCP permissions'),
    'agents': ('mcp-help', 'mcp', 'Inspect the MCP startup options'),
    'api-data': ('run-state', 'state.yaml', 'Run four visits with two users'),
    'flows': ('guidance', '--show-guidance', 'Inspect inherited directives'),
    'performance': ('run-datasets', 'datasets.yaml', 'Run the CSV baseline'),
    'resize': ('example-journey-resize-yaml', 'resize.yaml', 'Review the load plan'),
    'controls': ('terminal-control', 'Observe the change', 'Raise k6 from one to two users'),
    'monitoring': ('example-monitoring-books-yaml', 'books.yaml', 'Run the monitored bookstore'),
    'cloud-monitoring': ('run-retry', 'retry.yaml', 'Run the local readiness check'),
    'results': ('example-checkout-run-yml', 'run.yml', 'See a failing checkout verdict'),
    'cloud-scale': ('example-mixed-load-group-yaml', 'project pack', 'Review the files before upload'),
    'cloud': ('live-help', 'cloud', 'Inspect the cloud commands locally'),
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

def clip(key,caption):
    for suffix in ('.gif','.png'):
        if not Path('assets/tours/'+key+suffix).is_file():
            raise ValueError('Missing terminal capture for '+key)
    base='../assets/tours/'+key
    caption=html.escape(caption)
    width,height=(1010,468) if key=='terminal-control' else (1111,415)
    return (f'<figure><img alt="{caption}" width="{width}" height="{height}" data-motion="{base}" src="{base}.png">'
            f'<figcaption>{caption} <a href="{base}.gif">GIF</a> <button class="toggle">Play</button></figcaption></figure>')

def inline(body,key):
    recording,needle,caption=guides[key]
    blocks=list(re.finditer(r'<pre\b.*?</pre>',body,re.S))
    match=next((m for m in blocks if needle in html.unescape(re.sub('<[^>]+>', '', m[0]))),None)
    if not match:
        match=next((m for m in re.finditer(r'<(?:p|h2)\b.*?</(?:p|h2)>',body,re.S) if needle in m[0]),None)
    if not match:
        raise ValueError(f'Find a related step for {key} ({needle})')
    end=match.end()
    if body.startswith('</div>',end):end+=len('</div>')
    if key=='controls':end=body.index('</p>',end)+4
    return body[:end]+clip(recording,caption)+body[end:]

def lookup(body,key):
    if key.startswith('executor-'):
        recording,caption=key,'Lint '+key[9:]+' configuration locally'
    elif key=='cli' or key.startswith('cli-'):
        recording='cmd-'+(key[4:] or 'root')
        caption='Read command help in the terminal'
    else:
        recording,caption={
            'journey':('run-state','Example · Run a stateful API journey'),
            'intent':('compile-native','Example · Compile a CSS action in a flow'),
            'browser':('example-journey-twins-yaml','Example · Plan two browser assertions'),
            'workload':('example-load-lab-jmeter-yaml','Example · Run the JMeter CSV lab'),
            'modules':('example-monitoring-books-yaml','Example · Collect bookstore metrics'),
            'results':('example-checkout-run-yml','Example · Reproduce a failed assertion'),
            'operator':('mcp-help','Check the MCP startup permissions'),
            'utilities':('convert-jmx','Convert the Books JMX file'),
        }[key]
    start=body.index('Serve MCP over stdio') if key=='operator' else body.index('Monitoring sources') if key=='modules' else 0
    boundary='</table>' if key in ('modules','utilities') else '</pre>'
    end=body.index(boundary,start)+len(boundary)
    return body[:end]+clip(recording,caption)+body[end:]
