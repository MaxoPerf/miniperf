"""Fixtures for site/record.py: which folder, files and loopback servers each clip's command needs."""
from __future__ import annotations
import json, os, re
from pathlib import Path

SITE = Path(__file__).resolve().parent
GUIDES = SITE / 'guides'

JOURNEY = ['node', 'examples/api/journey/server.mjs']          # port 41417
LOAD_LAB = ['node', 'examples/engines/load-lab/server.mjs']         # port 8787


LOCKS = SITE / 'locks'
DEBUG = ['node', 'examples/journey/debug-fixture.mjs']      # port 8080
SHOP = ['node', 'examples/ai/flow-control/shop.mjs']          # port 41421


def recipe(key, row):
    """The fixtures of a clip, with the loopback server its files name and the lock files compiled once with a provider."""
    found = base_recipe(key, row)
    if found is None:
        return None
    lab = dict(found['lab'])
    cwd, setup, text = lab.get('cwd', '.'), list(lab.get('setup', ())), ''
    for name in dict.fromkeys(re.findall(r'[\w./-]+\.ya?ml\b', row.get('command', ''))):
        file = SITE.parent / cwd / name
        text += file.read_text() if file.is_file() else ''
        lock = LOCKS / (re.sub(r'\.ya?ml$', '', os.path.normpath(os.path.join(cwd, name))).replace('/', '__') + '.lock.yaml')
        if lock.is_file() and 'miniperf compile' not in row['command']:
            setup.append(f'cp "$MINIPERF_ROOT/site/locks/{lock.name}" {re.sub(r".ya?ml$", ".lock.yaml", name)}')
    if not lab.get('servers') or lab['servers'] == [JOURNEY]:   # a recipe that names its own servers knows better
        lab['servers'] = list(lab.get('servers') or ())
        lab['servers'] += [server for port, server in ((41417, JOURNEY), (8787, LOAD_LAB), (8080, DEBUG), (41421, SHOP))
                           if f':{port}/' in text and server not in lab['servers']]
    # A command that names the loopback runtime provider gets the fixture that answers it; it serves the library too.
    command = row.get('command', '')
    if (port := re.search(r'--runtime-endpoint http://127\.0\.0\.1:(\d+)', command)):
        lab['servers'] = [server for server in lab['servers'] if server != JOURNEY or port[1] != '41417']
        # The flow-control shop answers its own questions; every other name is the fixture model.
        provider = SHOP if port[1] == '41421' else ['env', f'PORT={port[1]}', 'node', str(SITE / 'record-inference.mjs')]
        if port[1] == '41421' or not any(str(SITE / 'record-inference.mjs') in server for server in lab['servers']):
            lab['servers'] = [server for server in lab['servers'] if server != provider] + [provider]
    # The inference fixture serves the library too, and answers when a clip compiles an English line.
    servers = [['node', str(SITE / 'record-inference.mjs')] if server == JOURNEY else server for server in lab['servers']]
    lab['servers'] = [server for i, server in enumerate(servers) if server not in servers[:i]]
    return dict(found, lab=dict(lab, setup=setup))


def base_recipe(key, row):
    """Return {'lab': Lab kwargs, ...} for a text clip, or None when this machine cannot run the real command."""
    command = row.get('command', '')
    if key.startswith('terminal-'):
        return dict(lab=dict(cwd='examples/engines/load-lab', servers=[LOAD_LAB]))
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
    if key == 'example-journey-sdk-hooks-yaml':   # the SDK guide's measured-plugin package, built and installed beforehand
        return dict(lab=dict(setup=SDK_MODULES + ['miniperf sdk scaffold measured-plugin --typescript >/dev/null',
                                                  'npm run build --prefix measured-plugin >/dev/null',
                                                  'mkdir -p examples/api/journey/node_modules', 'cp -R measured-plugin examples/api/journey/node_modules/']), timeout=180)
    if key == 'example-journey-managed-reservation-yaml':   # the site is named only in the command; the runtime stand-in is added for its port
        return dict(lab=dict(servers=[JOURNEY]), timeout=120)
    if key in ('example-journey-checkout-yaml', 'example-hero-checkout-ai-yaml'):   # the public demo store, one user; the stand-in answers the photo check
        setup = ['cp "$MINIPERF_ROOT/site/assets/checkout.lock.yaml" examples/api/journey/checkout.lock.yaml'] if 'journey' in key else []
        return dict(lab=dict(setup=setup, servers=[['node', str(SITE / 'record-inference.mjs')]]), timeout=180)
    if key == 'example-ai-flow-control-visit-yaml':   # the compile asks the loopback fixture model; the run replays the lock
        return dict(lab=dict(servers=[['node', str(SITE / 'record-inference.mjs')]]), timeout=180)
    if key == 'example-ai-flow-control-branch-yaml':
        return dict(lab=dict(servers=[['node', 'examples/ai/flow-control/shop.mjs']],
                             setup=['miniperf compile examples/ai/flow-control/branch.yaml']))
    if key == 'example-load-lab-jmeter-live-yaml':   # its plugin comes from the prepared tools cache: a recording has no network
        return dict(lab=dict(cwd='examples/engines/load-lab', servers=[LOAD_LAB], env={'XDG_CACHE_HOME': '/tmp/mp/lab/cache'},
                             setup=['mkdir -p "$XDG_CACHE_HOME/miniperf/tools"; cp -R "$(dirname "$MINIPERF_NPM_CACHE")/jmeter-plugins" "$XDG_CACHE_HOME/miniperf/tools/"']))
    if 'examples/performance/api-load/' in command:   # one compile writes the lock of the two English requests
        return dict(lab=dict(servers=[['node', 'examples/performance/api-load/server.mjs'], ['env', 'PORT=41417', 'node', str(SITE / 'record-inference.mjs')]],
                             setup=['miniperf compile examples/performance/api-load/shop.yaml --correlate >/dev/null']), timeout=240)
    if key.startswith('example-mixed-load-'):   # its files name the library address without a path
        return dict(lab=dict(servers=[JOURNEY]), timeout=120)
    if key.startswith('example-load-lab-'):
        return dict(lab=dict(cwd='examples/engines/load-lab', servers=[LOAD_LAB]))
    if key.startswith('example-monitoring-'):
        return dict(lab=dict(cwd='examples/integrations/monitoring', servers=[['node', 'examples/integrations/monitoring/server.mjs']]), timeout=90)
    if key.startswith('example-extension-'):
        more = ['miniperf compile journey.yaml >/dev/null'] if key.endswith('journey-yaml') else []
        return dict(lab=dict(cwd='examples/extensions/extension', setup=EXTENSION + more))
    if key.startswith('executor-'):
        guide = json.loads((GUIDES.parent / 'ref/executors.json').read_text())[key[9:]]
        script = {'probe.mjs': re.search(r'```js\n(.*?)```', guide, re.S)[1]} if key == 'executor-external' else {}
        return dict(lab=dict(files={key[9:] + '.yaml': re.search(r'```yaml\n(.*?)```', guide, re.S)[1], 'items.csv': 'item\natlas\nnovel\n', **script},
                             servers=[LOAD_LAB]), timeout=120)
    if key == 'install-tools':
        return dict(lab=dict(), timeout=120)
    if key == 'example-functional-replay-replay-yml':
        return dict(lab=dict())
    if key == 'example-connect-connect-yaml':
        return dict(lab=dict(servers=[JOURNEY, ['node', 'examples/journey/warehouse-http.mjs']], env={'LIBRARY': 'http://127.0.0.1:41417', 'STOCK': 'http://127.0.0.1:41419', 'LIBRARY_TOKEN': 'example-library-token'}))
    if key == 'example-secret-binding-catalog-yaml':   # the token lives in the process environment, never in the typed command
        return dict(lab=dict(cwd='examples/secret-binding', servers=[['node', '-e', "require('http').createServer((q, r) => r.end('[]')).listen(41419, '127.0.0.1')"]], env={'SITE': 'http://127.0.0.1:41419', 'CATALOG_TOKEN': 'example-catalog-token-value'}))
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
    if key in ('compile', 'compile-native', 'compile-project'):   # the loopback provider also writes the step for the one English line
        return dict(lab=dict(servers=[['node', str(SITE / 'record-inference.mjs')]]), timeout=120)
    if key == 'replay-project':
        return dict(lab=dict(servers=[['node', str(SITE / 'record-inference.mjs')]], setup=['miniperf compile examples/journey/miniperf.yaml >/dev/null']), timeout=120)
    tunnels = {'LIBRARY': 'http://127.0.0.1:41417', 'STOCK': 'http://127.0.0.1:41419'}
    warehouse = ['node', 'examples/journey/warehouse-http.mjs']          # port 41419
    if key == 'example-connect-journey-yaml':
        return dict(lab=dict(servers=[JOURNEY, warehouse], env=dict(tunnels, LIBRARY_TOKEN='example-library-token')))
    if key == 'example-journey-mcp-tunnel-yaml':
        return dict(lab=dict(servers=[JOURNEY, warehouse], env=tunnels))
    if key == 'example-journey-tunnel-yaml':
        return dict(lab=dict(servers=[JOURNEY], env=tunnels))
    if key in ('example-journey-providers-yaml', 'example-journey-choose-yaml'):
        name = key.split('-')[2]
        return dict(lab=dict(servers=[JOURNEY], setup=[f'miniperf compile examples/journey/{name}.yaml >/dev/null']))
    if key in ('example-journey-named-yaml', 'example-journey-flows-read-with-identity-yaml'):
        return dict(lab=dict(servers=[JOURNEY], env={'READER': 'demo'}))
    if key == 'example-hero-checkout-ramp-yaml':
        return dict(lab=dict(servers=[['node', 'examples/hero/checkout-server.mjs']]))
    if key in JOURNEY_RUNS:
        return dict(lab=dict(servers=[JOURNEY]), timeout=120)
    if key == 'example-journey-sign-in-yaml':   # the demo store's published account, from the caller's environment only
        return dict(lab=dict(env={name: os.environ[name] for name in ('SHOPPER_EMAIL', 'SHOPPER_PASSWORD')}), timeout=120)
    if 'miniperf run examples/api/journey/' in command:
        return dict(lab=dict(servers=[JOURNEY]), timeout=120)
    if 'examples/' in command and 'cd ' not in command:
        return dict(lab=dict())
    return CUSTOM.get(key)


# Local packages a scaffolded TypeScript plugin builds against, without the registry.
SDK_MODULES = ['rm node_modules', 'mkdir -p node_modules/.bin node_modules/@maxoperf node_modules/@types',
               'ln -s "$MINIPERF_ROOT" node_modules/@maxoperf/miniperf', 'ln -s "$MINIPERF_ROOT/node_modules/@types/node" node_modules/@types/node',
               'ln -s "$MINIPERF_ROOT/node_modules/typescript/bin/tsc" node_modules/.bin/tsc']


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
RULES_ONLY = {'MINIPERF_AI_PROVIDER': '', 'MINIPERF_AI_MODEL': '', 'MINIPERF_AI_ENDPOINT': ''}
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
    'cmd-plugin-install': dict(lab=dict(PLUGIN_LAB, servers=PLUGIN_LAB['servers'] + [LOAD_LAB], setup=PLUGIN_SETUP,
                                    files={'shop.yaml': lambda: fence('install-plugins.md', 'Save this as `shop.yaml`')}), timeout=150),
    'cmd-plugin-list': dict(lab=dict(PLUGIN_LAB, setup=PLUGIN_SETUP + [PLUGIN_ENV + 'miniperf plugin install checkout-asserts --yes']), timeout=90),
    'native-verdict': dict(lab=dict(files={'api.yaml': API, 'check.mjs': lambda: fence('native-api.md', 'Save the following as `check.mjs`')},
                                    setup=['rm node_modules', 'mkdir -p node_modules/@maxoperf', 'ln -s "$MINIPERF_ROOT" node_modules/@maxoperf/miniperf']), timeout=180),
    'cmd-ai-discover': dict(lab=dict()),
    'example-jvm-junit-run-yaml': dict(lab=dict(cwd='examples/engines/jvm-junit', setup=['cp "$MINIPERF_TEST_JUNIT_JAR" console.jar']), timeout=180),
    'example-python-pytest-run-yaml': dict(lab=dict(cwd='examples/engines/python-pytest')),
    'cmd-project-add-library': dict(lab=dict(servers=[JOURNEY], files={'miniperf.yaml': 'version: 1\nscenarios:\n  main:\n    steps:\n      - go: http://127.0.0.1:41417/record\n',
                                                   'repo/pages/login-page.ts': 'export class LoginPage {}\n'},
                                             setup=['git -C repo init -q', 'git -C repo -c user.name=lab -c user.email=lab@example.invalid add .',
                                                    'git -C repo -c user.name=lab -c user.email=lab@example.invalid commit -qm pages'])),
    'cmd-init': dict(lab=dict(servers=[SHOP])),
    'version': dict(lab=dict(setup=['cp examples/journey/tunnel.yaml books.yaml'])),
    'cmd-doctor': dict(lab=dict(cwd='examples/api/first-run', servers=[JOURNEY])),
    'cmd-cloud': dict(lab=dict(setup=['cp examples/journey/reserve.txt .', 'miniperf project import-ai reserve.txt -o reserve.yaml >/dev/null'])),
    'cmd-project-import-ai': dict(lab=dict(servers=[JOURNEY], setup=['cp examples/journey/reserve.txt .'])),
    'cmd-project-import-mcp': dict(lab=dict(cwd='examples/journey')),
    'cmd-project-tools': dict(lab=dict(cwd='examples/journey')),
    'convert-jmx': dict(lab=dict(cwd='examples/engines/load-lab', servers=[LOAD_LAB])),
    'sdk-scaffold': dict(lab=dict(files={'run.yaml': lambda: fence('extension.md', 'Save this Workload as `run.yaml`')},
                                  setup=SDK_MODULES + ['ln -s ../my-probe node_modules/my-probe']), timeout=180),
    'example-extensions-engine-plugin-journey-yaml': dict(lab=dict(cwd='examples/extensions/engine-plugin',
                                                                   servers=[['node', 'examples/extensions/engine-plugin/server.mjs']])),
    'sdk-check': dict(lab=dict(cwd='examples/extensions/extension', setup=EXTENSION)),
    'import-formats': dict(lab=dict()),
    'import-results': dict(lab=dict(files={'good.jtl': 'timeStamp,elapsed,label,responseCode,success,failureMessage\n1710000000000,40,Checkout,200,true,\n1710000000100,60,Checkout,200,true,\n',
                                            'import.yaml': lambda: fence('import-results.md', 'Save the following as `import.yaml`')})),
    'import-locust': dict(lab=dict(files={'samples.jsonl': lambda: fence('import-results.md', 'create a local Locust listener record').split('\n', 1)[1].rsplit('DATA', 1)[0],
                                          'locust.yaml': lambda: fence('import-results.md', 'Save this as `locust.yaml`')})),
    'monitor-lag': dict(lab=dict(files={'input.jtl': JTL, 'queue.yaml': lambda: fence('monitor-criteria.md', 'Save the reusable monitor as `queue.yaml`'),
                                        'run.yaml': lambda: fence('monitor-criteria.md', 'Save the workload beside it as `run.yaml`')})),
    'monitor-extension': dict(lab=dict(files=LAG_PROJECT, setup=['rm node_modules', 'miniperf sdk scaffold lag-reader --monitor >/dev/null', 'npm init -y >/dev/null', 'mkdir -p node_modules/@maxoperf',
                                        'ln -s "$MINIPERF_ROOT" node_modules/@maxoperf/miniperf', 'cp -R lag-reader node_modules/lag-reader'])),
    'mcp-session': dict(lab=dict(files={'api.yaml': API, 'rpc.jsonl': MCP_INIT + '{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n'}, setup=[])),
    'mcp-api': dict(lab=dict(files={'api.yaml': API, 'rpc.jsonl': lambda: fence('agent-load.md', 'save these three JSON messages')})),
    'native-api': dict(lab=dict(files={'api.yaml': API}, servers=[['node', '--input-type=module', '-e', fence('native-api.md', 'Start the example bookstore in a separate').split('\n', 1)[1].rsplit('JS', 1)[0]]])),
    'correlation': dict(lab=dict(files=CORRELATION_FILES, servers=[['node', 'store.mjs']], env=RULES_ONLY), timeout=180),
    'correlation-run': dict(lab=dict(files=CORRELATION_FILES, servers=[['node', 'store.mjs']], env=RULES_ONLY, setup=CORRELATE + [
        'miniperf compile shop.yaml --correlate visits.json --approve-correlation review.json --accept-correlation 1 --output reviewed'])),
}


