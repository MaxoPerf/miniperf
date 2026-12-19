"""Public YAML reference coverage independently of the docs inventory."""
from contextlib import chdir
from pathlib import Path
import json
import subprocess
import unittest

import markdown
from reference import references

HERE = Path(__file__).resolve().parent

# Regression: nested fields, protocol switches and mixed segment spellings were
# invisible. Each spelling must resolve to one definition in the right format.
CASES = {
    'Journey YAML': [
        ('expectedVersion', 'expected-version', 'server.expectedVersion', 'mcp.servers.<name>.expected-version'),
        ('delayMs', 'delay-ms', 'request.retry.delayMs', 'request.retry.delay-ms'),
        ('request.upload.contentType', 'request.upload.content-type'),
        ('request.upload',), ('upload', 'step.upload'), ('upload.chooser',),
        ('browser.viewport.width',), ('browser.proxy.bypass',),
        ('ai.compiled.wait.locators.by',), ('tool.functions.<name>.resource',),
        ('request.assertJsonpath.expectedValue', 'request.assert-jsonpath.expected-value'),
        ('assertPageContains.ignoreCase', 'assert-page-contains.ignore-case'),
        ('if.notEquals', 'assert.not-equals'), ('await.timeoutMs', 'barrier.timeout-ms'),
        ('ai.compiled.scriptEval.vars.read', 'ai.compiled.script-eval.vars.read'),
    ],
    'Workload YAML': [
        ('rteAction', 'rte-action', 'scenarios.<name>.requests.rteAction'),
        ('attentionKey', 'attention-key', 'execution.scenario.requests.attention-key'),
        ('terminalType', 'terminal-type', 'scenarios.<name>.rteConfig.terminal-type'),
        ('rteConfig.ssl', 'rte-config.ssl', 'scenarios.<name>.rteConfig.ssl', 'execution.scenario.rte-config.ssl'),
        ('waitFor.cursor', 'wait-for.cursor', 'scenarios.<name>.requests.waitFor.cursor'),
        ('waitFor.sync', 'wait-for.sync', 'execution.scenario.requests.wait-for.sync'),
        ('waitFor.cursor.timeout', 'wait-for.cursor.timeout'),
        ('waitFor.text.timeout', 'wait-for.text.timeout'),
        ('waitFor.silent.timeout', 'wait-for.silent.timeout'),
        ('fields.text', 'execution.scenario.requests.fields.text'),
        ('extractFieldPosition.varname', 'extract-field-position.varname'),
        ('connectionTimeout', 'connection-timeout', 'execution.scenario.rte-config.connectionTimeout'),
        ('waitFor.silent.stableTime', 'scenarios.<name>.requests.wait-for.silent.stable-time'),
        ('settings.captureErrorBodies', 'settings.capture-error-bodies'),
        ('settings.master_publish_url', 'settings.master-publish-url', 'settings.masterPublishUrl'),
        ('execution.liveControl.maxVus', 'execution.live-control.max-vus',
         'execution.liveControl.max-vus', 'execution.live-control.maxVus'),
        ('modules.remote-jmeter.bridgeToken', 'modules.remote-jmeter.bridge-token'),
    ],
}


def verify_rows(rows, read):
    for fmt, cases in CASES.items():
        by_term = {}
        for row in rows:
            if row['format'] == fmt and 'parent' in row:
                for term in [row['title'], *row['aliases']]:
                    by_term.setdefault(term, set()).add(row['href'])
        for terms in cases:
            targets = by_term.get(terms[0], set())
            assert len(targets) == 1, (terms, targets)
            for term in terms[1:]:
                assert by_term.get(term) == targets, (term, targets, by_term.get(term))
            path, anchor = next(iter(targets)).split('#')
            for ext in ('md', 'html'):
                text = read(path, ext)
                assert text.count(f'id="{anchor}"') == 1, (path, ext, anchor)
                line = text.split(f'id="{anchor}"')[1].split('</tr>' if ext == 'html' else '\n')[0]
                assert terms[0].split('.')[-1] in line, (path, ext, line)
                if terms[0] == 'delayMs':
                    assert 'integer, min 1, max 60000' in line and 'Required' in line, line
                if terms[0] == 'expectedVersion':
                    assert 'string' in line and 'Optional' in line, line
                # The editor's upload description combines both namespaces.
                # Only a browser action can use the file picker.
                if terms[0] == 'request.upload':
                    assert 'multipart' in line and 'chooser' not in line and 'picker' not in line, line
                if terms[0] == 'upload':
                    assert 'chooser' in line and 'multipart' not in line, line
                if terms[0] == 'rteConfig.ssl':
                    assert all(value in line for value in ('Required', 'NONE', 'TLS', 'SSLV3')), line
        if fmt == 'Workload YAML':
            assert not {'modules.remoteJmeter.bridgeToken', 'settings.env.capture-error-bodies'} & by_term.keys()
        else:
            assert not {'request.headers.expected-version', 'request.json.delay-ms'} & by_term.keys()

    # Scan all declarations, including union branches and named definitions.
    def properties(node):
        if isinstance(node, dict):
            yield from node.get('properties', {})
            for child in node.values():
                yield from properties(child)
        if isinstance(node, list):
            for child in node:
                yield from properties(child)
    schema = json.loads((HERE.parent / 'schemas/journey-v1.schema.json').read_text())
    leaves = {term.split('.')[-1] for row in rows if row['format'] == 'Journey YAML'
              for term in [row['title'], *row['aliases']]}
    assert not set(properties(schema)) - leaves, sorted(set(properties(schema)) - leaves)


def verify_yaml_reference(search, site):
    verify_rows(search, lambda path, ext: (site / path).with_suffix('.' + ext).read_text())


class YamlReference(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rows, pages = [], {}
        with chdir(HERE):
            for key, _, text, meta in references(include_commands=False):
                if key not in ('journey', 'browser', 'intent', 'modules', 'workload'):
                    continue
                pages[key, 'md'] = text
                pages[key, 'html'] = markdown.markdown(text, extensions=['tables', 'fenced_code', 'attr_list'])
                rows.extend(dict(item, parent=key, href=key + '#' + item['anchor']) for item in meta['entries'])
        cls.rows, cls.pages = rows, pages

    def test_scoped_spellings_in_both_formats(self):
        self.assertEqual(len(self.rows), len({row['id'] for row in self.rows}))
        verify_rows(self.rows, lambda key, ext: self.pages[key, ext])

    def test_native_upload_example(self):
        # A browser chooser slipped into the API description. Compile the
        # documented part and verify that the browser-only option is rejected.
        example = self.pages['journey', 'md'].split('For example, put `upload: ')[1].split('`')[0]
        subprocess.run(['node', '--input-type=module', '-e', """
            import assert from 'node:assert/strict';
            import {apiNativePlan} from './dist/journey/api-native-plan.js';
            import {project} from './test/api-intent-fixture.mjs';
            const request = extra => '      - id: send\\n        request: {url: "BASE/upload", method: POST, status: 201, upload: ' +
              process.argv[1].slice(0,-1) + extra + '}}';
            const compile = extra => apiNativePlan(project(request(extra),'http://127.0.0.1:1'));
            assert.deepEqual(compile('').steps[0].upload, {field:'report',filename:'report.txt',content:'Demo',
              contentType:'application/octet-stream'});
            assert.throws(()=>compile(', chooser: true'), /chooser/);
        """, example], cwd=HERE.parent, check=True)

    def test_terminal_fixture_fields_reach_their_own_scope(self):
        # The spelling snapshot only lists aliases. Check single-word fields
        # independently with the complete runtime JMX fixture.
        fixture = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', """
            import assert from 'node:assert/strict';
            import {rteProjectionScenario} from './test/fixtures/jmeter-rte.mjs';
            import {jmeterRequestTree} from './dist/executors/jmeter-dsl.js';
            const scenario = rteProjectionScenario();
            const request = scenario.requests[0];
            request.fields = [{row:4,column:5,text:'x'},{label:'login',text:'demo'},{tabs:0,text:'tabs'}];
            Object.assign(request['wait-for'],{silent:{'stable-time':'65ms',timeout:'2s'}});
            request['wait-for'].text.timeout='3s';
            const generate = () => jmeterRequestTree(scenario,{},{protocolHandlers:['rte']});
            const xml = generate();
            for(const prop of ['waitSyncTimeout','waitCursorColumn','waitSilentTime','waitTextTimeout'])
                assert(xml.includes('RTESampler.'+prop));
            console.log(JSON.stringify(scenario));
            delete scenario['rte-config'].ssl;
            assert.throws(generate,/ssl/);
        """], cwd=HERE.parent, text=True))
        paths = {term for row in self.rows if row['format'] == 'Workload YAML'
                 for term in [row['title'], *row['aliases']]}
        def verify(node, prefix):
            if isinstance(node, dict):
                for key, value in node.items():
                    self.assertTrue(prefix + key in paths, prefix + key)
                    verify(value, prefix + key + '.')
            elif isinstance(node, list):
                for value in node:
                    verify(value, prefix)
        for prefix in ('scenarios.<name>.', 'execution.scenario.'):
            verify(fixture, prefix)

    def test_parser_scopes(self):
        # The public workload snapshot excludes protocol-specific paths. Check the
        # actual parser, including data that must stay literal, outside options.mjs.
        subprocess.run(['node', '--input-type=module', '-e', """
            import assert from 'node:assert/strict';
            import {workloadKeys} from './dist/workload-keys.js';
            import {normalizeProjectKeys} from './dist/journey/yaml-keys.js';
            const literal = {delayMs:1, 'delay-ms':2};
            const journey = normalizeProjectKeys({
              mcp:{servers:{myServer:{'expected-version':'1'}}},
              scenarios:{a:{steps:[{request:{retry:{'delay-ms':50},json:literal}}]}}
            });
            assert.equal(journey.mcp.servers.myServer.expectedVersion, '1');
            assert.deepEqual(journey.scenarios.a.steps[0].request, {retry:{delayMs:50},json:literal});
            const request = {rteAction:'SEND_INPUT',attentionKey:'ENTER',waitFor:{silent:{stableTime:'1s'}}};
            const scenario = {protocol:'rte',rteConfig:{terminalType:'VT420-7',connectionTimeout:'4s'},requests:[request]};
            const result = workloadKeys({scenarios:{myName:scenario},settings:{'capture-error-bodies':true},
              execution:[{liveControl:{'max-vus':3}}]});
            assert.deepEqual(result.scenarios.myName['rte-config'], {'terminal-type':'VT420-7','connection-timeout':'4s'});
            assert.deepEqual(result.scenarios.myName.requests[0], {'rte-action':'SEND_INPUT','attention-key':'ENTER',
              'wait-for':{silent:{'stable-time':'1s'}}});
            assert.equal(result.settings.captureErrorBodies, true);
            assert.equal(result.execution[0]['live-control']['max-vus'], 3);
            assert.throws(()=>workloadKeys({scenarios:{a:{protocol:'rte',requests:[{...request,'rte-action':'SEND_INPUT'}]}}}), /rte-action/);
            assert.deepEqual(workloadKeys({scenarios:{a:{requests:[request]}}}).scenarios.a.requests[0],request);
        """], cwd=HERE.parent, check=True)
