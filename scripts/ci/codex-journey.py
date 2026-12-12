"""Exercise the installed Codex MCP client and a local model on a disposable project."""
import argparse
import json
import os
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path == '/v1/projects/proj-1/miniperf/library':
            assert self.headers.get('Authorization') == 'Bearer fixture-only'
            self.reply(self.server.bundle)
            return
        assert not self.headers.get('Authorization') and not self.headers.get('Cookie')
        self.server.hits.append(self.path)
        if self.server.scripts and self.path == '/fixture.js':
            self.send_response(200)
            self.send_header('Content-Type', 'text/javascript')
            self.end_headers()
            self.wfile.write(b'''document.querySelector("summary").onclick = () => {
                document.querySelector("p").textContent = "private fixture body";
            };''')
            return
        if self.path == '/fixture':
            self.send_response(200)
            self.end_headers()
            if self.server.scripts:
                self.wfile.write(b'<details><summary>Open</summary><p>pending</p></details><script src="/fixture.js"></script>')
            else:
                self.wfile.write(b'<details><summary>Open</summary><p>private fixture body</p></details>')
            return
        if self.path == self.server.healthy:
            self.reply(dict(message='private fixture body'))
            return
        self.send_response(404)
        self.end_headers()
        self.wfile.write(b'private fixture body')

    def do_PUT(self):
        assert self.path == '/v1/projects/proj-1/miniperf/library'
        assert self.headers.get('Authorization') == 'Bearer fixture-only'
        assert self.headers.get('X-Account-Id') == 'account-1'
        assert self.server.bundle is None
        payload = json.loads(self.rfile.read(int(self.headers['content-length'])))['payload']
        receipt = dict(sequence=1, revision=payload['revision'], digest=payload['revision'])
        self.server.bundle = dict(receipt, payload=payload)
        self.reply(receipt)

    def reply(self, body):
        self.send_response(200 if body else 404)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())


def diagnose(port, model, observation, healthy):
    # The model can select only a path at this test's origin. Never send the source or a body.
    payload = {
        'model': model, 'temperature': 0, 'seed': 41, 'max_tokens': 40,
        'messages': [
            {'role': 'system', 'content': 'Copy the replacement URL path from the service notice into JSON.'},
            {'role': 'user', 'content': 'GET /old returned 404. Replacement path: /status'},
            {'role': 'assistant', 'content': '{"path":"/status"}'},
            {'role': 'user', 'content': 'GET /missing returned ' + observation['responseCode'] +
             '. Replacement path: ' + healthy}
        ],
        'response_format': {'type': 'json_schema', 'json_schema': {'name': 'repair', 'strict': True,
            'schema': {'type': 'object', 'properties': {'path': {'type': 'string',
                'enum': ['/missing', '/ready', '/health']}}, 'required': ['path'], 'additionalProperties': False}}}
    }
    request = urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions',
                                     json.dumps(payload).encode(), {'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=30) as response:
        prediction = json.loads(json.load(response)['choices'][0]['message']['content'])
    assert prediction == {'path': healthy}, 'Model failed to select the working endpoint'
    return prediction['path']


def run(args, root, server):
    project, home = root / 'project', root / 'codex'
    project.mkdir()
    home.mkdir()
    origin = f'http://127.0.0.1:{server.server_port}'
    flags = [str(args.cli.resolve()), 'mcp', '--workspace', str(project), '--allow-writes',
             '--allow-local-run', origin, '--allow-cloud', '--origin', origin, '--account',
             'account-1', '--project', 'proj-1', '--name', 'library', '--token-env', 'FIXTURE_TOKEN']
    if args.browser:
        flags.extend(['--allow-browser-debug', origin])
        if args.scripts:
            flags.extend(['--allow-browser-scripts', '--debug-asset', '/fixture.js'])
    (home / 'config.toml').write_text(
        '[mcp_servers.miniperf]\ncommand = ' + json.dumps(shutil.which('node')) +
        '\nargs = ' + json.dumps(flags) + '\nenv = { FIXTURE_TOKEN = "fixture-only" }\n')
    (root / 'scratch').mkdir()
    env = dict(PATH=os.environ['PATH'], HOME=str(root), CODEX_HOME=str(home), TMPDIR=str(root / 'scratch'))
    client = subprocess.Popen(['codex', 'app-server', '--stdio'], cwd=project, env=env,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, text=True, start_new_session=True)
    prompts = []
    serial = 0

    def send(**message):
        client.stdin.write(json.dumps(dict(jsonrpc='2.0', **message)) + '\n')
        client.stdin.flush()

    def rpc(method, params, expected=None, accept=False):
        nonlocal serial
        serial += 1
        send(id=serial, method=method, params=params)
        signal.alarm(30)
        try:
            for line in client.stdout:
                message = json.loads(line)
                if message.get('method') == 'mcpServer/elicitation/request':
                    data = message['params']
                    prompt = data.get('message') or data['request']['message']
                    assert expected and prompt.startswith(expected), prompt[:70]
                    assert 'fixture-only' not in prompt
                    prompts.append([expected, accept])
                    send(id=message['id'], result={'action': 'accept' if accept else 'decline',
                                                    'content': {'confirm': True} if accept else None})
                elif message.get('id') == serial and 'method' not in message:
                    if 'error' in message:
                        raise RuntimeError(message['error'])
                    return message['result']
            raise RuntimeError('Codex client closed')
        finally:
            signal.alarm(0)

    def tool(name, fields, prompt=None, accept=True):
        count = len(prompts)
        reply = rpc('mcpServer/tool/call', dict(threadId=thread, server='miniperf',
                    tool=name, arguments=fields), prompt, accept)
        assert len(prompts) == count + int(bool(prompt)), name
        assert 'private fixture body' not in str(reply) and 'fixture-only' not in str(reply)
        assert bool(reply.get('isError')) != accept, (name, reply.get('content'))
        return json.loads(reply['content'][0]['text'])

    def yaml(path):
        return f'scenarios:\n  smoke:\n    steps:\n      - request: {{url: "{origin}{path}", status: 200}}\n'

    try:
        rpc('initialize', {'clientInfo': {'name': 'journey_fixture', 'version': '1'},
                           'capabilities': {'experimentalApi': True}})
        send(method='initialized')
        thread = rpc('thread/start', dict(cwd=str(project), ephemeral=True,
                     approvalPolicy='on-request', sandbox='read-only'))['thread']['id']
        inventory = rpc('mcpServerStatus/list', dict(threadId=thread, detail='full'))['data']
        assert any(p['name'] == 'miniperf' and 'cloud_apply' in p['tools'] for p in inventory)
        path = dict(path='smoke.yaml')
        version = dict(schemaVersion='1.0.0')
        create = dict(**path, content=yaml('/missing'))
        tool('project_create', create, 'Create the proposed journey?', False)
        assert not (project / path['path']).exists()
        tool('project_create', create, 'Create the proposed journey?')
        assert tool('project_validate', path)['valid']
        assert tool('project_tools', path) == dict(connected=False, tools=[])
        assert tool('journey_compile', path)['preview']
        debug = {**path, **version}
        failed = tool('journey_debug', debug, 'Run these GET requests')
        assert failed['failedStep'] == 1 and failed['samples'][0]['responseCode'] == '404'
        fixed = yaml(diagnose(args.port, args.model, failed['samples'][0], server.healthy))
        edit = dict(**path, content=fixed)
        review = tool('project_preview', edit)
        assert review['valid']
        tool('project_apply', dict(**edit, baseDigest=review['baseDigest'],
             previewId=review['previewId'], confirmed=True), 'Apply the previously reviewed change')
        success = tool('journey_debug', debug, 'Run these GET requests')
        assert success['passed'] and success['samples'][0]['responseCode'] == '200'
        for action, local in [('push', 'smoke.yaml'), ('pull', 'copy')]:
            plan = tool('cloud_preview', dict(**version, action=action, path=local))
            result = tool('cloud_apply', dict(**version, previewId=plan['previewId']), 'Approve ' + action)
            assert result['applied'] and not result['startsTest']
        assert (project / 'copy/smoke.yaml').read_text() == fixed
        assert server.hits == ['/missing', server.healthy]
        if args.browser:
            mixed = dict(path='mixed.yaml')
            steps = [dict(request=dict(url=origin + server.healthy, extract=dict(text='$.message'))),
                     dict(go=origin + '/fixture'), dict(click=dict(css='summary')),
                     dict(assertText=dict(css='p', expected='${text}'))]
            tool('project_create', dict(**mixed, content=json.dumps(dict(scenarios=dict(check=dict(steps=steps))))),
                 'Create the proposed journey?')
            state = tool('journey_debug_start', dict(**mixed, **version), 'Allow one two-minute debug run?')
            assert state['state'] == 'paused' and state['step'] == 1
            session = dict(**version, sessionId=state['sessionId'])
            for command, expected in [('step', 'paused'), ('step', 'paused'), ('step', 'paused'), ('resume', 'passed')]:
                tool('journey_debug_control', dict(**session, revision=state['revision'], command=command))
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline:
                    state = tool('journey_debug_status', session)
                    if state['state'] not in ('running', 'pausing'):
                        break
                    time.sleep(.1)
                assert state['state'] == expected, state
                assert state['variables'] == [dict(name='text', type='string')]
                if state['state'] == 'paused' and state['step'] in (3, 4):
                    assert state['matches'] == 1
                    view = tool('journey_debug_snapshot', dict(**session, revision=state['revision']))
                    assert 'private fixture body' not in json.dumps(view)
                    expected_tag = 'summary' if state['step'] == 3 else 'p'
                    assert [n['tag'] for n in view['nodes'] if n['target'] and n['visible']] == [expected_tag]
                    assert [n['expanded'] for n in view['nodes'] if n['tag'] == 'details'] == [state['step'] == 4]
            assets = ['/fixture.js'] if args.scripts else []
            assert len(state['samples']) == 4 and server.hits[2:] == [server.healthy, *assets, '/fixture']
        print(json.dumps(dict(client=subprocess.check_output(['codex','--version'],env=env,text=True).strip(),
                         hits=server.hits, approvals=len(prompts)-1, declined=1,
                         revision=result['revision'], restored=True)))
    finally:
        client.stdin.close()
        try:
            client.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(client.pid, signal.SIGKILL)
            client.wait()


def timeout(*_):
    raise TimeoutError('Codex RPC deadline exceeded')


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Assertions must be enabled')
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', action='store_true', help='Also step through a static Chrome fixture')
    parser.add_argument('--scripts', action='store_true', help='Use a local click handler in the browser fixture')
    parser.add_argument('--port', type=int, required=True, help='Local model HTTP port')
    parser.add_argument('--healthy', choices=['/ready', '/health'], default='/ready')
    parser.add_argument('--model', default='local')
    parser.add_argument('--cli', type=Path, default=Path('dist/cli.js'))
    options = parser.parse_args()
    if options.scripts:
        options.browser = True
    signal.signal(signal.SIGALRM, timeout)
    with tempfile.TemporaryDirectory() as temp, ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
        server.hits, server.bundle, server.healthy = [], None, options.healthy
        server.scripts = options.scripts
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            run(options, Path(temp), server)
        finally:
            server.shutdown()
