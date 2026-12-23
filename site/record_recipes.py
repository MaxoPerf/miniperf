"""Fixtures for site/record.py: which folder, files and loopback servers each clip's command needs."""
from __future__ import annotations
import json, os, re
from pathlib import Path

SITE = Path(__file__).resolve().parent
GUIDES = SITE / 'guides'

JOURNEY = ['node', 'examples/api/journey/server.mjs']          # port 41417
LOAD_LAB = ['node', 'examples/engines/load-lab/server.mjs']         # port 8787
INTERACTIVE = {'terminal-results', 'terminal-control'}


def recipe(key, row):
    """Return {'lab': Lab kwargs, ...} for a text clip, or None when this machine cannot run the real command."""
    command = row.get('command', '')
    if key in NEEDS_EXTERNAL_TOOL:
        return None
    if os.environ.get('CLIP_TOOLS'):   # programs prepared outside the repository (see record_tools.py)
        import record_tools
        if key in (tool := record_tools.recipes()):
            return tool[key]
    if key in ('native-control-export', 'native-control-launch'):
        setup = ["sed 's/executor: http,/executor: http, driver: k6,/' examples/ai/flow-control/branch.yaml > journey.yaml",
                 'miniperf compile journey.yaml']
        if key == 'native-control-launch':
            setup.append('miniperf compile --frozen journey.yaml --executor k6 --output scripts')
            return dict(lab=dict(setup=setup, servers=[['node', 'examples/ai/flow-control/shop.mjs']]))
        return dict(lab=dict(setup=setup))
    if key == 'compiled-order-replay':
        return dict(lab=dict(files={'record-compiled-branch.mjs': (SITE / 'record-compiled-branch.mjs').read_text()}), timeout=150)
    if key == 'example-ai-flow-control-branch-yaml':
        return dict(lab=dict(servers=[['node', 'examples/ai/flow-control/shop.mjs']],
                             setup=['miniperf compile examples/ai/flow-control/branch.yaml']))
    if key.startswith('example-load-lab-'):
        return dict(lab=dict(cwd='examples/engines/load-lab', servers=[LOAD_LAB]))
    if key.startswith('example-monitoring-'):
        return dict(lab=dict(cwd='examples/integrations/monitoring', servers=[['node', 'examples/integrations/monitoring/server.mjs']]), timeout=90)
    if key.startswith('example-extension-'):
        more = ['miniperf compile journey.yaml >/dev/null'] if key.endswith('journey-yaml') else []
        return dict(lab=dict(cwd='examples/extensions/extension', setup=EXTENSION + more))
    if key.startswith('executor-'):
        guide = json.loads((GUIDES.parent / 'ref/executors.json').read_text())[key[9:]]
        return dict(lab=dict(files={key[9:] + '.yaml': re.search(r'```yaml\n(.*?)```', guide, re.S)[1], 'items.csv': 'item\natlas\nnovel\n'},
                             servers=[LOAD_LAB]), timeout=120)
    if key == 'install-tools':
        return dict(lab=dict(), timeout=120)
    if key == 'example-functional-replay-replay-yml':
        return dict(lab=dict())
    if key == 'example-connect-connect-yaml':
        return dict(lab=dict(servers=[JOURNEY, ['node', 'examples/journey/warehouse-http.mjs']]))
    if key == 'example-secret-binding-catalog-yaml':   # the token lives in the process environment, never in the typed command
        return dict(lab=dict(servers=[['node', '-e', "require('http').createServer((q, r) => r.end('[]')).listen(41419, '127.0.0.1')"]], env={'SITE': 'http://127.0.0.1:41419', 'CATALOG_TOKEN': 'example-catalog-token-value'}))
    if key == 'example-page-object-run-yaml':
        page = ('<!doctype html><label>Book <input id="book"></label><button>Reserve</button><p role="status"></p>'
                "<script>document.querySelector('button').onclick=()=>{document.querySelector('[role=status]').textContent='Reserved '+document.querySelector('#book').value}</script>")
        return dict(lab=dict(cwd='examples/browser/page-object', servers=[['node', '-e', f"require('http').createServer((q, r) => r.end({json.dumps(page)})).listen(41418, '127.0.0.1')"]]), timeout=120)
    if key == 'example-guided-secrets-yaml':   # the token lives in the process environment, never in the typed command
        server = "require('http').createServer((q, r) => r.writeHead(q.headers.authorization === 'Bearer example-api-token' ? 200 : 401).end('{}')).listen(41418, '127.0.0.1')"
        return dict(lab=dict(cwd='examples/browser/guided', servers=[['node', '-e', server]], env={'LIBRARY_URL': 'http://127.0.0.1:41418', 'API_TOKEN': 'example-api-token'}), timeout=120)
    if key == 'example-guided-session-transfer-yaml':
        server = ("require('http').createServer((q, r) => q.url === '/login' ? r.writeHead(204, {'set-cookie': 'session=demo; Path=/'}).end() "
                  ": r.writeHead(200, {'content-type': 'text/html'}).end(/session=demo/.test(q.headers.cookie) ? '<h1>Signed in</h1>' : '<h1>Signed out</h1>')).listen(41418, '127.0.0.1')")
        return dict(lab=dict(cwd='examples/browser/guided', servers=[['node', '-e', server]]), timeout=120)
    if key == 'example-guided-tool-sources-yaml':
        server = ("require('http').createServer((q, r) => { let b = ''; q.on('data', d => b += d); q.on('end', () => "
                  "r.end(JSON.stringify({schemaVersion: 1, result: JSON.parse(b).arguments.cents}))) }).listen(41418, '127.0.0.1')")
        return dict(lab=dict(cwd='examples/browser/guided', servers=[['node', '-e', server]]), timeout=120)
    if key == 'example-api-load-shop-yaml':
        return dict(lab=dict(servers=[['node', 'examples/performance/api-load/server.mjs']]))
    if key == 'example-http-runtime-shop-yaml':
        return dict(lab=dict(servers=[['node', 'examples/ai/http-runtime/server.mjs']]))
    if key in ('runtime-eval', 'cmd-ai-probe'):
        model = 'tiles' if key == 'cmd-ai-probe' else 'forest'
        return dict(lab=dict(servers=[['node', str(SITE / 'record-inference.mjs')]], env={'ENDPOINT': 'http://127.0.0.1:41417/v1'}), timeout=120)
    if key == 'replay-project':
        return dict(lab=dict(servers=[JOURNEY], setup=['miniperf compile examples/journey/miniperf.yaml >/dev/null']), timeout=120)
    if key in JOURNEY_RUNS:
        return dict(lab=dict(servers=[JOURNEY]), timeout=120)
    if 'examples/' in command and 'cd ' not in command:
        return dict(lab=dict())
    return CUSTOM.get(key)


def fence(guide, marker, skip=0):
    """The fenced block after the first occurrence of `marker` in a guide, so fixtures stay the documented text."""
    text = (GUIDES / guide).read_text()
    at = text.index(marker)
    return list(re.finditer(r'```\w*\n(.*?)```', text[at:], re.S))[skip][1]


LOCK_SDK = ("node -e \"const f='package-lock.json',l=JSON.parse(fs.readFileSync(f));"
            "l.packages['node_modules/@maxoperf/miniperf-sdk']={version:JSON.parse(fs.readFileSync(process.env.MINIPERF_ROOT+'/packages/sdk/package.json')).version};"
            "fs.writeFileSync(f,JSON.stringify(l))\"")
# `npm install --install-links @maxoperf/miniperf ./plugin` without the registry: install the plugin, link this build.
EXTENSION = ['npm init -y >/dev/null', 'npm install --ignore-scripts --install-links --offline --legacy-peer-deps --no-audit --no-fund ./plugin >/dev/null',
             'mkdir -p node_modules/@maxoperf', 'ln -s "$MINIPERF_ROOT" node_modules/@maxoperf/miniperf', LOCK_SDK]


# Clips whose real command drives a third-party program that is not installed here (set by the first failed run).
NEEDS_EXTERNAL_TOOL = set()   # every clip can be recorded once the programs are prepared (see record_tools.py)
JOURNEY_RUNS = {'example-api-first-run-books-yaml', 'run-datasets', 'run-cores', 'run-retry', 'run-state', 'replay-project'}
API = lambda: fence('native-api.md', 'Save this as `api.yaml`')
JTL = "timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n"
STORE = lambda: fence('correlation.md', 'Save the following as `store.mjs`')
MCP_INIT = ('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},'
            '"clientInfo":{"name":"bookshop","version":"1.0.0"}}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
CORRELATE = ['node record.mjs', 'miniperf plan shop.yaml --correlate visits.json --output review.json']
CORRELATION_FILES = {'store.mjs': STORE, 'shop.yaml': lambda: fence('correlation.md', 'Save the original test as `shop.yaml`'),
                     'record.mjs': lambda: fence('correlation.md', 'Save this as `record.mjs`')}
LAG_PROJECT = {'input.jtl': JTL, 'orders.txt': '1000\n', 'returns.txt': '1001\n',
               'queue.yaml': lambda: fence('monitor-extension.md', 'Create `queue.yaml`'),
               'run.yaml': lambda: fence('monitor-extension.md', 'Create `run.yaml`')}

PLUGIN_LAB = dict(files={}, servers=[['python3', '-m', 'http.server', '8789', '--bind', '127.0.0.1']],
                  env={'MINIPERF_PLUGIN_REGISTRY_URL': 'http://127.0.0.1:8789/index.json', 'MINIPERF_PLUGIN_TRUSTED_KEYS': 'key.pem',
                       'XDG_CACHE_HOME': 'cache', 'npm_config_cache': 'npmcache', 'npm_config_registry': 'http://127.0.0.1:8789',
                       'npm_config_fund': 'false', 'npm_config_audit': 'false'})
PLUGIN_ENV = 'MINIPERF_PLUGIN_REGISTRY_URL=http://127.0.0.1:8789/index.json MINIPERF_PLUGIN_TRUSTED_KEYS=key.pem XDG_CACHE_HOME=cache npm_config_cache=npmcache npm_config_registry=http://127.0.0.1:8789 '
PLUGIN_SETUP = ['node "$MINIPERF_ROOT/site/record-plugin-fixture.mjs"']

CUSTOM = {
    'cmd-plugin-search': dict(lab=dict(PLUGIN_LAB, setup=PLUGIN_SETUP), timeout=90),
    'cmd-plugin-install': dict(lab=dict(PLUGIN_LAB, setup=PLUGIN_SETUP), timeout=120),
    'cmd-plugin-list': dict(lab=dict(PLUGIN_LAB, setup=PLUGIN_SETUP + [PLUGIN_ENV + 'miniperf plugin install checkout-asserts --yes']), timeout=90),
    'native-verdict': dict(lab=dict(files={'api.yaml': API, 'check.mjs': lambda: fence('native-api.md', 'Save the following as `check.mjs`')},
                                    setup=['rm node_modules', 'mkdir -p node_modules/@maxoperf', 'ln -s "$MINIPERF_ROOT" node_modules/@maxoperf/miniperf']), timeout=180),
    'cmd-ai-discover': dict(lab=dict()),
    'example-jvm-junit-run-yaml': dict(lab=dict(cwd='examples/engines/jvm-junit', setup=['cp "$MINIPERF_TEST_JUNIT_JAR" console.jar']), timeout=180),
    'example-python-pytest-run-yaml': dict(lab=dict(cwd='examples/engines/python-pytest')),
    'cmd-project-add-library': dict(lab=dict(files={'miniperf.yaml': 'version: 1\nscenarios:\n  main:\n    steps:\n      - go: http://127.0.0.1:41417/\n',
                                                   'repo/pages/login-page.ts': 'export class LoginPage {}\n'},
                                             setup=['git -C repo init -q', 'git -C repo -c user.name=lab -c user.email=lab@example.invalid add .',
                                                    'git -C repo -c user.name=lab -c user.email=lab@example.invalid commit -qm pages'])),
    'cmd-init': dict(lab=dict(servers=[LOAD_LAB])),
    'version': dict(lab=dict(setup=['cp examples/journey/tunnel.yaml books.yaml'])),
    'cmd-doctor': dict(lab=dict(setup=['cp examples/journey/tunnel.yaml books.yaml'])),
    'cmd-cloud': dict(lab=dict(setup=['cp examples/journey/reserve.txt .', 'miniperf project import-ai reserve.txt -o reserve.yaml >/dev/null'])),
    'cmd-project-import-ai': dict(lab=dict(setup=['cp examples/journey/reserve.txt .'])),
    'cmd-project-import-mcp': dict(lab=dict(cwd='examples/journey')),
    'cmd-project-tools': dict(lab=dict(cwd='examples/journey')),
    'convert-jmx': dict(lab=dict(cwd='examples/engines/load-lab')),
    'sdk-scaffold': dict(lab=dict()),
    'example-extensions-engine-plugin-journey-yaml': dict(lab=dict(cwd='examples/extensions/engine-plugin',
                                                                   servers=[['node', 'examples/extensions/engine-plugin/server.mjs']])),
    'sdk-check': dict(lab=dict(cwd='examples/extensions/extension', setup=EXTENSION)),
    'import-formats': dict(lab=dict()),
    'import-results': dict(lab=dict(files={'good.jtl': 'timeStamp,elapsed,label,responseCode,success,failureMessage\n1710000000000,40,Checkout,200,true,\n1710000000100,60,Checkout,200,true,\n',
                                            'import.yaml': lambda: fence('import-results.md', 'Save the following as `import.yaml`')})),
    'import-locust': dict(lab=dict(files={'samples.jsonl': lambda: fence('import-results.md', 'create a local Locust listener record').split('\n', 1)[1].rsplit('DATA', 1)[0],
                                          'locust.yaml': lambda: fence('import-results.md', 'Save this as `locust.yaml`')})),
    'monitor-lag': dict(lab=dict(files={'input.jtl': JTL, 'queue.yaml': lambda: fence('monitoring.md', 'Save the reusable monitor as `queue.yaml`'),
                                        'run.yaml': lambda: fence('monitoring.md', 'Save the workload beside it as `run.yaml`')})),
    'monitor-extension': dict(lab=dict(files=LAG_PROJECT, setup=['miniperf sdk scaffold lag-reader --monitor >/dev/null', 'npm init -y >/dev/null', 'mkdir -p node_modules/@maxoperf',
                                        'ln -s "$MINIPERF_ROOT" node_modules/@maxoperf/miniperf', 'cp -R lag-reader node_modules/lag-reader'])),
    'mcp-session': dict(lab=dict(files={'api.yaml': API, 'rpc.jsonl': MCP_INIT + '{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n'}, setup=[])),
    'mcp-api': dict(lab=dict(files={'api.yaml': API, 'rpc.jsonl': lambda: fence('mcp.md', 'save these three JSON messages')})),
    'native-api': dict(lab=dict(files={'api.yaml': API}, servers=[LOAD_LAB])),
    'correlation': dict(lab=dict(files=CORRELATION_FILES, servers=[['node', 'store.mjs']])),
    'correlation-run': dict(lab=dict(files=CORRELATION_FILES, servers=[['node', 'store.mjs']], setup=CORRELATE + [
        'miniperf compile shop.yaml --correlate visits.json --approve-correlation review.json --accept-correlation 1 --output reviewed'])),
}


