// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const pty = fileURLToPath(new URL('./fixtures/provider-handoff-pty.py',import.meta.url));
const testId = 'tst-0000000001';
const runId = 'run-0000000001';
const projectId = 'prj-0000000001';
const workspaceId = 'ws-0000000001';

for (const interactive of [false,true]) test(`regular CLI reviews a saved workload and ${interactive ? 'opens its run receipt' : 'declines piped input'}`,{skip:interactive && process.platform==='win32'},async t=>{
  const dir = await mkdtemp(join(tmpdir(),'miniperf-handoff-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const project = join(dir,'checkout project');
  await mkdir(project);
  const yaml = 'execution:\n- executor: k6\n  scenario: checkout\nscenarios:\n  checkout:\n    requests:\n    - http://127.0.0.1:1/test\n';
  const file = join(project,'checkout.yml');
  await writeFile(file,yaml);
  const starts = [];
  const methods = [];
  const server = createServer(async (req,res)=>{
    const parts = [];
    for await (const part of req) parts.push(part);
    methods.push(req.method);
    res.setHeader('content-type','application/json');
    const endpoint = req.url;
    if (endpoint===`/v1/tests/${testId}`) res.end(JSON.stringify({name:'checkout load',projectId,workspaceId,
      loadProfile:{virtualUsers:12,agentCount:2,sourceText:'private authoring context'},
      locationPlan:{rows:[{kind:'managed',region:'fixture-region',runnerCount:2,weight:1}],managedRegions:['fixture-region']}}));
    else if (endpoint===`/v1/tests/${testId}/files`) res.end(JSON.stringify({files:[{
      fileId:'file-1',filename:'checkout.yml',fileRole:'entrypoint',uploadState:'ready',
      sha256Hex:createHash('sha256').update(yaml).digest('hex') }]}));
    else if (endpoint==='/v1/runs' && req.method==='POST') {
      starts.push({body:JSON.parse(Buffer.concat(parts)),key:req.headers['idempotency-key']});
      res.end(JSON.stringify({runId,status:'queued'}));
    } else if (endpoint===`/v1/runs/${runId}`) res.end('{"status":"passed"}');
    else { res.statusCode=404; res.end('{}'); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const args = [cli,'-n',file,'-o','provisioning=maxoperf','-o',`modules.maxoperf.test-id=${testId}`,
    '-o',`modules.maxoperf.project-id=${projectId}`,'-o',`modules.maxoperf.workspace-id=${workspaceId}`];
  const env = {...process.env,MAXOPERF_API_URL:`http://127.0.0.1:${server.address().port}`,MAXOPERF_API_KEY:'local-example-key',
    MAXOPERF_ACCOUNT_ID:'acn-0000000001',MAXOPERF_CONSOLE_URL:'https://console.example.invalid'};
  const child = interactive ? spawn('python3',[pty,process.execPath,...args],{cwd:dir,env}) : spawn(process.execPath,args,{cwd:dir,env});
  const chunks = [];
  child.stdout.on('data',chunk=>chunks.push(chunk));
  child.stderr.on('data',chunk=>chunks.push(chunk));
  child.stdin.end();
  const status = await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  const output = Buffer.concat(chunks).toString();
  assert.equal(status,interactive ? 0 : 1,output);
  assert.match(output,/"virtualUsers": 12/);
  assert.match(output,/fixture-region/);
  assert.match(output,/"action": "unchanged"/);
  assert.match(output,/"cost": "unavailable"/);
  assert.doesNotMatch(output,/local-example-key|private authoring context/);
  if (interactive) {
    assert.equal(starts.length,1);
    assert.deepEqual(starts[0].body,{testId});
    assert.ok(starts[0].key);
    assert.match(output,/https:\/\/console\.example\.invalid\/runs\/run-0000000001/);
  } else assert.deepEqual([...new Set(methods)],['GET']);
});
