// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { compileConfig } from '../dist/config.js';
import { compilePlan } from '../dist/plan.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const run = promisify(execFile);
const toolValue = reply => JSON.parse(reply.content[0].text);

// feature: mcpTools/project_apply mcpTools/project_preview mcpTools/project_validate
// feature: cliFlags/allow-writes
test('CLI author and external stdio MCP compile nested workspace inputs and bind approval to their contents', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'assistant-project-'));
  t.after(() => rm(parent, {recursive:true, force:true}));
  const root = join(parent, 'workspace');
  const app = join(root, 'performance');
  await mkdir(join(app, 'layers'), {recursive:true});
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.end(''); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/checkout`;
  const selected = 'performance/main.yml';
  const original = 'execution:\n  - executor: jmeter\n    scenario: {requests: ["/"]}\n';
  const proposed = 'included-configs: [layers/load.yml]\nexecution:\n  - executor: k6\n    scenario: cart\n    iterations: 3\n';
  const layer = 'included-configs: [cart.yml]\n"$execution": [{concurrency: 010}]\n';
  const cart = JSON.stringify({
    scenarios:{cart:{requests:[{url, label:'checkout', headers:{Authorization:'private-fixture-token'}}]}},
    services:[{module:'shellexec', startup:`touch "${join(root,'assistant-must-never-run')}"`}]
  });
  await writeFile(join(app, 'main.yml'), original);
  await writeFile(join(app, 'layers/load.yml'), layer);
  await writeFile(join(app, 'cart.yml'), cart);
  const transport = new StdioClientTransport({command:process.execPath, args:[cli, 'mcp', '--workspace', root, '--allow-writes'], cwd:root});
  const client = new Client({name:'outside-client',version:'1'}, {capabilities:{elicitation:{form:{}}}});
  client.setRequestHandler(ElicitRequestSchema, async () => ({action:'accept', content:{confirm:true}}));
  await client.connect(transport);
  t.after(() => client.close());
  const call = (name, args) => client.callTool({name, arguments:args});
  const author = (...extra) => run(process.execPath,[cli, 'assistant', 'author', '--file', selected, '--content', proposed, ...extra],{cwd:root});

  const preview = toolValue(await call('project_preview',{path:selected,content:proposed}));
  assert.equal(preview.valid,true);
  const cliPreview = JSON.parse((await author()).stdout).preview;
  assert.deepEqual(cliPreview.plan,preview.plan);
  assert.equal(cliPreview.baseDigest,preview.baseDigest);
  assert.equal(preview.plan.executions[0].settings.concurrency,8);
  assert.equal(preview.plan.executions[0].settings.iterations,3);
  assert.equal(preview.plan.executions[0].scenario.requests[0].label,'checkout');
  assert.doesNotMatch(JSON.stringify(preview), /private-fixture-token|127\.0\.0\.1/);

  await assert.rejects(run(process.execPath,[cli, 'assistant', 'author', '--file', selected, '--content', proposed + '# unreviewed amendment', '--apply', '--confirm', '--base-digest',cliPreview.baseDigest],{cwd:root}), /reviewed --base-digest/);
  // The byte-identical file now winning normal source discovery is a different reviewed input.
  await writeFile(join(root,'cart.yml'), cart);
  await assert.rejects(author('--apply','--confirm','--base-digest',cliPreview.baseDigest), /reviewed --base-digest/);
  await rm(join(root,'cart.yml'));
  await writeFile(join(app,'cart.yml'), cart + '\n');
  const applyArgs = {path:selected,content:proposed,baseDigest:preview.baseDigest,previewId:preview.previewId,confirmed:true};
  assert.equal((await call('project_apply',applyArgs)).isError,true);
  await assert.rejects(author('--apply','--confirm','--base-digest',cliPreview.baseDigest), /reviewed --base-digest/);
  assert.equal(await readFile(join(app,'main.yml'),'utf8'),original);
  const fresh = JSON.parse((await author()).stdout).preview;
  await author('--apply','--confirm','--base-digest',fresh.baseDigest);
  assert.equal(await readFile(join(app,'main.yml'),'utf8'),proposed);
  const validated = toolValue(await call('project_validate',{path:selected}));
  const cliValidation = JSON.parse((await run(process.execPath,[cli, 'assistant', 'author', '--file', selected],{cwd:root})).stdout).validation;
  assert.deepEqual(cliValidation, validated);
  const expected = compilePlan((await compileConfig([selected],{cwd:root})).config);
  expected.executions[0].scenario.requests[0].url = '[URL]';
  expected.executions[0].scenario.requests[0].headers.Authorization = '[REDACTED]';
  assert.deepEqual(validated.plan,expected);
  const revised = proposed.replace('iterations: 3','iterations: 4');
  const next = toolValue(await call('project_preview',{path:selected,content:revised}));
  const applied = toolValue(await call('project_apply',{path:selected,content:revised,baseDigest:next.baseDigest,previewId:next.previewId,confirmed:true}));
  assert.equal(applied.applied,true);
  assert.equal(await readFile(join(app,'main.yml'),'utf8'),revised);

  await writeFile(join(parent,'outside.yml'),cart);
  await symlink(join(app,'cart.yml'),join(app,'alias.yml'));
  await symlink(join(app,'layers'),join(app,'linked-layers'));
  await writeFile(join(app,'layers/load.yml'), JSON.stringify({'included-configs':[join(app,'cart.yml')]}));
  assert.equal(toolValue(await call('project_validate',{path:selected})).valid,true);
  for (const reference of [url,'file:///not-local.yml','../outside.yml',join(parent,'outside.yml'),'alias.yml','linked-layers/load.yml']) {
    await writeFile(join(app,'layers/load.yml'), JSON.stringify({'included-configs':[reference]}));
    const refused = toolValue(await call('project_validate',{path:selected}));
    assert.equal(refused.valid,false,reference);
    const attempt = await author().then(() => null, error => JSON.parse(error.stdout).preview);
    assert.equal(attempt?.valid,false,reference);
  }
  assert.equal(requests,0);
  await assert.rejects(access(join(root,'assistant-must-never-run')), {code:'ENOENT'});
});
