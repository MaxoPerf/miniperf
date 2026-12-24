// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from './mcp-client.mjs';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createEvidenceStore } from '../dist/evidence.js';
import { emitFailedExchange } from '../dist/executors/load/failed-exchange.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const driver = fileURLToPath(new URL('./fixtures/terminal-hold-pty.py', import.meta.url));
const SCENARIOS = [['scn-1','cart','k6'],['scn-2','pay','jmeter']];
const SECRETS = /user:pass|token=abc|Bearer secret|s3cr3t|hunter2/;
const exchange = (n, over = {}) => ({timestamp:1000 + n, duration:5, label:'checkout', code:'500', message:'boom', method:'POST',
  url:'https://user:pass@example.test/pay?token=abc', requestHeaders:{Authorization:'Bearer secret'},
  responseHeaders:{'Set-Cookie':'session=s3cr3t'}, requestBody:'{"password":"hunter2"}', responseBody:'failure ' + n, source:'test', status:500, ...over});
const sink = store => ({emit: async event => { store.record(event.evidence); }});

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-surfaces-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const path = join(dir, 'evidence.json');
  const store = createEvidenceStore({path, runnerId:'r', enabled:true}), ctx = sink(store);
  for (const [scenarioId, scenarioRef, executor] of SCENARIOS)
    for (let n = 0; n < 8; n++) await emitFailedExchange(ctx, {scenarioId, scenarioRef, executor}, exchange(n, {responseBody:`${scenarioRef} ${n}`}));
  store.flush();
  return {dir, path};
}

function writeResults(dir, evidence) {
  writeFileSync(join(dir, 'maxoperf-error-bodies.mixed.json'), JSON.stringify(evidence));
  const kpis = [];
  for (const [scenario_id, scenario_ref, executor] of SCENARIOS)
    for (const outcome of ['all', 'failed_error_code'])
      kpis.push({schema_version:1,timestamp:1000,scenario_id,scenario_ref,executor,source_kind:'kpi',sample_kind:'transaction',step_label:'',label:'checkout',outcome,count:8,
        sum_rt_ms:80,sumsq_rt_ms:800,min_rt_ms:10,max_rt_ms:10,rt_hist:{10:8}});
  const errors = kpis.filter(k => k.outcome === 'all').map(k => ({...k, source_kind:'error', aggregation:'1s', errorType:'error', responseCode:'500', responseMessage:'boom', sample_count:8}));
  writeFileSync(join(dir, 'maxoperf-kpis.ldjson'), kpis.map(k => JSON.stringify(k)).join('\n') + '\n');
  writeFileSync(join(dir, 'maxoperf-errors.ldjson'), errors.map(k => JSON.stringify(k)).join('\n') + '\n');
}
const inspect = (dir, ...flags) => {
  const r = spawnSync(process.execPath, [cli, 'inspect', dir, '--show-evidence', ...flags], {encoding:'utf8', timeout:30000});
  assert.equal(r.status, 0, r.stderr);
  return r.stdout + r.stderr;
};
const jsonEvidence = out => JSON.parse(out.trim()).evidence;
const plainEvidence = out => out.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));

test('inspect CLI (json and plain) keeps correlation and retention and never prints secrets from mixed-executor evidence', async t => {
  const {dir, path} = await setup(t);
  writeResults(dir, JSON.parse(readFileSync(path, 'utf8')));
  for (const [flags, rows] of [[[], jsonEvidence], [['--plain'], plainEvidence]]) {
    const out = inspect(dir, ...flags);
    assert.doesNotMatch(out, SECRETS);
    const items = rows(out);
    for (const [scenario_id, scenario_ref, executor] of SCENARIOS) {
      const own = items.filter(item => item.scenario_id === scenario_id);
      assert.deepEqual(own.map(item => item.role).sort(), ['first', 'last', 'last_n', 'last_n', 'last_n', 'last_n', 'last_n']);
      assert.ok(own.every(item => item.scenario_ref === scenario_ref && item.executor === executor && item.sample_label === 'checkout'));
      assert.deepEqual(own.filter(item => item.role !== 'last_n').map(item => item.response.body_text), [`${scenario_ref} 0`, `${scenario_ref} 7`]);
    }
    assert.equal(items.length, 14);
  }
});

test('readers redact a saved file that an older writer left unredacted', async t => {
  const {dir, path} = await setup(t);
  const items = JSON.parse(readFileSync(path, 'utf8'));
  for (const item of items) {
    item.response_message = 'boom password=hunter2';
    item.request.url = 'https://user:pass@example.test/pay?token=abc';
    item.request.headers = {Authorization:'Bearer secret', 'X-Trace':'Bearer secret'};
    item.request.body_text = '{"password":"hunter2","note":"kept"}';
    item.response.headers = {'Set-Cookie':'session=s3cr3t'};
    item.response.body_text = 'token=abc kept';
  }
  writeResults(dir, items);
  assert.match(readFileSync(join(dir, 'maxoperf-error-bodies.mixed.json'), 'utf8'), SECRETS);
  for (const flags of [[], ['--plain']]) {
    const out = inspect(dir, ...flags);
    assert.doesNotMatch(out, SECRETS);
    assert.match(out, /kept/);
  }
});

test('the terminal evidence view shows correlated failed exchanges without secrets', {skip:process.platform === 'win32', timeout:70000}, async t => {
  const {dir, path} = await setup(t);
  writeResults(dir, JSON.parse(readFileSync(path, 'utf8')));
  const run = spawnSync('python3', [driver, process.execPath, cli, 'inspect', dir, '--show-evidence'], {cwd:dir, encoding:'utf8', timeout:60000,
    env:{...process.env, TERM:'xterm-256color', LANG:'C.UTF-8', NO_COLOR:'1', CI:''},
    input:JSON.stringify({columns:120, rows:50, steps:[{expect:['checkout'], key:'\r'}, {expect:['Response body'], key:'q'}]})});
  assert.equal(run.status, 0, run.stderr);
  const screen = JSON.parse(run.stdout).frames[1];
  assert.match(screen, /first: POST/);
  assert.match(screen, /(cart|pay) 0/);
  assert.doesNotMatch(screen, SECRETS);
});

test('MCP evidence_list/detail return correlation and retention but no secrets or bodies without the details grant', async t => {
  const {dir, path} = await setup(t);
  const code = `import {runMcpServer} from ${JSON.stringify(new URL('../dist/mcp.js', import.meta.url).href)}; await runMcpServer({workspace:process.argv[1]});`;
  const client = new Client({name:'c', version:'1.0.0'}, {capabilities:{}});
  await client.connect(new StdioClientTransport({command:process.execPath, args:['--input-type=module', '-e', code, dir], stderr:'pipe'}));
  t.after(() => client.close());
  const body = r => JSON.parse(r.content[0].text);
  for (const [scenarioId, ref, executor] of [['scn-1','cart','k6'],['scn-2','pay','jmeter']]) {
    const list = body(await client.callTool({name:'evidence_list', arguments:{path:'evidence.json', scenarioId}}));
    assert.equal(list.total, 7, 'first + last + 5 recent retained');
    assert.doesNotMatch(JSON.stringify(list), SECRETS);
    assert.doesNotMatch(JSON.stringify(list), new RegExp(`${ref} \\d`), 'raw body text withheld');
    const detail = await client.callTool({name:'evidence_detail', arguments:{path:'evidence.json', scenarioId, index:0}});
    assert.doesNotMatch(JSON.stringify(detail), SECRETS);
    const denied = await client.callTool({name:'evidence_detail', arguments:{path:'evidence.json', scenarioId, index:0, includeBody:true}});
    assert.equal(denied.isError, true, 'body needs explicit grant');
    assert.match(JSON.stringify(list), new RegExp(`${executor}|${scenarioId}`));
  }
});
