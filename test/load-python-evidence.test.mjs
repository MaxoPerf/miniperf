// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {mkdtemp, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {errorSignature, stableLabelCatalogId} from '../dist/error-identity.js';

async function run(t, executor, scriptSource, origin, id, capture, concurrency = 1) {
  const dir = await mkdtemp(join(tmpdir(), 'python-evidence-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const script = join(dir, 'scenario.py'), artifacts = join(dir, 'artifacts');
  const config = join(dir, 'config.json');
  await writeFile(script, scriptSource);
  const execution = {executor, scenario:'journey', 'scenario-id':id, 'scenario-ref':'checkout', concurrency,
    env:{TARGET:origin, MARKER:id}, ...(executor === 'locust' ? {'hold-for':'3s'} : {iterations:1, 'fail-on-error':true})};
  await writeFile(config, JSON.stringify({settings:{'artifacts-dir':artifacts, captureErrorBodies:capture}, execution, scenarios:{journey:{script}}}));
  const child = spawn(process.execPath,['dist/cli.js','--quiet','--no-system-configs',config],{env:{...process.env,HOME:dir},stdio:['ignore','pipe','pipe']});
  let logs = '';
  for (const stream of [child.stdout,child.stderr]) stream.on('data', x => logs += x);
  const [code] = await once(child, 'close');
  assert.equal(code, 1, logs);
  const files = await readdir(artifacts);
  const bodies = files.find(x => x.startsWith('maxoperf-error-bodies.'));
  assert.equal(Boolean(bodies), capture);
  const rows = async prefix => (await readFile(join(artifacts, files.find(x => x.startsWith(prefix))), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  const scoped = files.find(x => x.startsWith('miniperf-scoped-error-bodies.v1.'));
  assert.equal(Boolean(scoped), capture);
  if (capture) {
    assert.equal(scoped,bodies.replace('maxoperf-error-bodies.','miniperf-scoped-error-bodies.v1.'));
    assert.deepEqual(JSON.parse(await readFile(join(artifacts,bodies),'utf8')),[]);
  }
  const evidence = scoped ? JSON.parse(await readFile(join(artifacts,scoped),'utf8')) : [];
  assert.ok(evidence.every(row=>row.sample_kind==='request'));
  const inspect = async tier => JSON.parse((await promisify(execFile)(process.execPath,
    ['dist/cli.js','inspect',artifacts,'--tier='+tier,'--show-evidence'],{signal:t.signal})).stdout);
  const requests = await inspect('request');
  assert.ok(requests.summary.knownFailures>0);
  assert.deepEqual(requests.evidence,evidence.map(row=>({...row,evidence_match:'error_group'})));
  assert.deepEqual((await inspect('transaction')).evidence,[]);
  return {evidence:evidence.filter(x => x.role==='first'), kpis:await rows('maxoperf-kpi'), errors:await rows('maxoperf-errors')};
}

const binary = Buffer.alloc(310000, 0x7f);
binary.write('token=public-binary-bytes',0);
binary[400]=0; binary[401]=0xff;
async function target(t) {
  const seen = [];
  const server = createServer(async(req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const path = new URL(req.url,'http://fixture').pathname;
    seen.push({path,body:Buffer.concat(chunks).toString()});
    const status = ['/ok','/assert','/consumed'].includes(path) ? 200 : 503;
    const type = path==='/binary' ? 'application/octet-stream' : 'text/plain';
    res.writeHead(status, {'Content-Type':type, 'X-Response':'from-server'});
    res.end(path==='/binary' ? binary : path==='/empty' ? '' : path==='/stream' ? 'still readable' : 'witness-'+path);
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => {server.closeAllConnections();server.close();});
  return {origin:'http://127.0.0.1:'+server.address().port, seen};
}

const locust = `from locust import HttpUser, FastHttpUser, task, constant
import os
class Standard(HttpUser):
    host = os.environ['TARGET']
    wait_time = constant(60)
    @task
    def exercise(self):
        self.client.post('/failure?token=private-query', name='checkout', data='{"password":"private-body","marker":"'+os.environ['MARKER']+'"}', headers={'Authorization':'Bearer private-header', 'Content-Type':'application/json'})
        with self.client.get('/assert', name='content', catch_response=True) as response:
            response.failure('content mismatch')
        response = self.client.get('/stream', name='unread', stream=True)
        try:
            if response.raw.read() == b'still readable':
                self.client.get('/consumed', name='customer stream consumed')
        finally:
            response.close()
        self.client.get('/binary', name='binary')
        self.client.get('/empty', name='empty')
        self.client.get('/ok', name='ok')
class Fast(FastHttpUser):
    host = os.environ['TARGET']
    wait_time = constant(60)
    @task
    def exercise(self):
        with self.client.get('/assert', name='fast content', catch_response=True) as response:
            response.failure('fast mismatch')
`;

test('native Locust preserves failed HTTP and manual verdicts, real body bytes, and stream ownership across execution identities', {skip:!process.env.MINIPERF_LOCUST_PATH, timeout:60000}, async t => {
  const {origin,seen} = await target(t);
  const ids = ['scope-one','scope-two','scope-disabled'];
  const runs = await Promise.all(ids.map((id,i)=>run(t,'locust',locust,origin,id,i!==2,2)));
  assert.equal(seen.filter(x=>x.path==='/consumed').length,3);
  assert.deepEqual(seen.filter(x=>x.path==='/failure').map(x=>JSON.parse(x.body).marker).sort(),[...ids].sort());
  for (const [i,{evidence,kpis,errors}] of runs.entries()) {
    assert.equal(kpis.filter(x=>x.label==='content' && x.outcome==='failed_assertion').reduce((n,x)=>n+x.count,0),1);
    assert.equal(kpis.filter(x=>x.label==='checkout' && x.outcome==='failed_error_code').reduce((n,x)=>n+x.count,0),1);
    if(i===2){ assert.deepEqual(evidence,[]); continue; }
    assert.equal(evidence.length,6);
    assert.ok(evidence.every(x=>x.scenario_id===ids[i] && x.scenario_ref==='checkout' && x.executor==='locust' && x.capture_source==='locust-hook'));
    const byLabel = Object.fromEntries(evidence.map(x=>[x.sample_label,x]));
    for(const row of evidence) {
      const group = errors.find(e=>e.label===row.sample_label);
      assert.equal(row.error_key,errorSignature(group.responseCode,group.responseMessage));
      assert.equal(row.label_id,stableLabelCatalogId(row.sample_label));
    }
    const fail=byLabel.checkout;
    assert.equal(fail.response_code,'503'); assert.equal(fail.response_message,'Service Unavailable for url: checkout');
    assert.equal(fail.response.status,503); assert.equal(fail.response.body_text,'witness-/failure');
    assert.equal(fail.request.method,'POST'); assert.equal(JSON.parse(fail.request.body_text).marker,ids[i]);
    assert.doesNotMatch(JSON.stringify(evidence),/private-(query|header|body)/);
    assert.equal(byLabel.content.response_code,'500'); assert.equal(byLabel.content.response.status,200); assert.equal(byLabel.content.response.body_text,'witness-/assert');
    assert.equal(byLabel['fast content'].response.status,200); assert.equal(byLabel['fast content'].response.body_text,'witness-/assert');
    assert.equal(byLabel.empty.response.body_availability,'known_empty');
    assert.equal(byLabel.unread.response.body_availability,'unavailable');
    const captured=byLabel.binary.response; assert.equal(captured.body_bytes,binary.length); assert.equal(captured.body_truncated,true);
    assert.equal(captured.body_encoding,'base64'); assert.deepEqual(Buffer.from(captured.body_text,'base64'),binary.subarray(0,65536));
  }
});

test('native Molotov attaches consumed bytes to failed requests and leaves scenario-only assertions and unread streams distinct', {skip:!process.env.MINIPERF_MOLOTOV_PATH,timeout:30000}, async t => {
  const {origin,seen} = await target(t);
  const source=`from molotov import scenario
import os
@scenario()
async def journey(session):
    base = os.environ['TARGET']
    async with session.post(base+'/failure',data=b'molotov request',headers={'Content-Type':'text/plain'}) as response:
        assert await response.read() == b'witness-/failure'
    async with session.get(base+'/partial') as response:
        assert await response.content.read(2) == b'wi'
        assert await response.read() == b'tness-/partial'
    async with session.get(base+'/stream') as response:
        assert response.status == 503
    async with session.get(base+'/ok') as response:
        assert await response.read() == b'witness-/ok'
    assert False, 'scenario-only assertion'
`;
  const result=await run(t,'molotov',source,origin,'molotov-scenario',true);
  assert.deepEqual(seen.map(x=>x.path),['/failure','/partial','/stream','/ok']);
  assert.deepEqual(result.evidence.map(x=>new URL(x.request.url).pathname).sort(),['/failure','/partial','/stream']);
  const failed=result.evidence.find(x=>x.request.url.endsWith('/failure'));
  assert.equal(failed.request.body_text,'molotov request');assert.equal(failed.response.body_text,'witness-/failure');
  assert.equal(failed.scenario_id,'molotov-scenario');assert.equal(failed.response.status,503);
  for (const path of ['/stream','/partial']) assert.equal(result.evidence.find(x=>x.request.url.endsWith(path)).response.body_availability,'unavailable');
  assert.equal(result.kpis.filter(x=>x.label==='journey' && x.outcome==='failed_assertion').reduce((n,x)=>n+x.count,0),1);
});
