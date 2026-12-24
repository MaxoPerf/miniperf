// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {corpusHash,listCases} from '../dist/bench/corpus.js';

const all=['browser','api','load','runtime-ai'];
const exec=promisify(execFile);
const quiet={MINIPERF_AI_PROVIDER:'',MINIPERF_COMPILE_PROVIDER:'',MINIPERF_RUNTIME_PROVIDER:''};
const cli=(args,env={},cliFile=resolve('dist/cli.js'))=>exec(process.execPath,[cliFile,...args],{env:{...process.env,...quiet,...env},timeout:100000});
const scratch=async t=>{const d=await mkdtemp(join(tmpdir(),'bench-pipe-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;};
const read=async f=>JSON.parse(await readFile(f,'utf8'));

// E1-E4 and E5 share one built-CLI run so the corpus is only executed twice (base, head).
async function benchRun(t,out,env={}){
  const xdg=await scratch(t);
  await cli(['bench','run','--suite',all.join(','),'--out',out,'--repeats','1'],{XDG_CONFIG_HOME:xdg,...env});
  return out;
}

test('E1-E5 built CLI: every case present, runtime-ai untested, md lists all, stable hash, compare clean',async t=>{
  const dir=await scratch(t);
  const base=await benchRun(t,join(dir,'base'));
  const summary=await read(join(base,'summary.json'));
  const cases=listCases(all);
  // E1: exactly one row per corpus case, none dropped.
  assert.equal(summary.rows.length,cases.length);
  assert.deepEqual(summary.rows.map(r=>r.suite+'/'+r.caseId).sort(),cases.map(c=>c.suite+'/'+c.caseId).sort());
  // E3: runtime-ai present and untested without a provider.
  const ai=summary.rows.filter(r=>r.suite==='runtime-ai');
  assert.ok(ai.length>0);
  for(const r of ai){assert.equal(r.untested,true);assert.equal(r.pass,null);}
  // E2: summary.md lists every caseId.
  const md=await readFile(join(base,'summary.md'),'utf8');
  for(const c of cases)assert.ok(md.includes(c.caseId),'summary.md misses '+c.caseId);
  // E4: unchanged corpus -> identical corpusHash, equal to the library's.
  const head=await benchRun(t,join(dir,'head'));
  const second=await read(join(head,'summary.json'));
  assert.equal(second.meta.corpusHash,summary.meta.corpusHash);
  assert.equal(summary.meta.corpusHash,corpusHash(all));
  // E5: two identical runs -> exit 0 (exec rejects on non-zero), no regressions.
  // p95 overhead is wall-clock and noisy between runs; the generous threshold keeps this about pass/untested/missing cases.
  const cmp=await cli(['bench','compare','--base',join(base,'summary.json'),'--head',join(head,'summary.json'),'--max-regression','100000']);
  assert.match(cmp.stdout,/no regressions/);
});

test('E6 runtime-ai with a scripted real-shaped HTTP provider configured through env: aiDecisions.matched, untested false',async t=>{
  const server=createServer((req,res)=>{
    let body='';req.on('data',c=>body+=c);
    req.on('end',()=>{
      const id=[...body.matchAll(/observationId\\*":\\*"([0-9a-f-]{36})/g)].pop()?.[1];
      const content=JSON.stringify({decision:{kind:'assertion',schemaVersion:2,observationId:id,outcome:/paid/.test(body)?'pass':'fail'}});
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}));
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const dir=await scratch(t);
  const out=join(dir,'ai');
  await cli(['bench','run','--suite','runtime-ai','--out',out,'--repeats','1'],{XDG_CONFIG_HOME:dir,
    MINIPERF_COMPILE_PROVIDER:'local',MINIPERF_COMPILE_MODEL:'m1',MINIPERF_COMPILE_ENDPOINT:'http://127.0.0.1:'+server.address().port+'/v1'});
  const {rows}=await read(join(out,'summary.json'));
  assert.ok(rows.length>0);
  for(const r of rows){
    assert.equal(r.untested,false,r.notes);
    assert.ok(r.aiDecisions&&r.aiDecisions.matched>=1,JSON.stringify(r));
    assert.equal(typeof r.costUsd,'number');
  }
});

test('E7 packed tarball without repo siblings: bench run exits 1 with the repo-only message, no stack',async t=>{
  const dir=await scratch(t);
  const packed=await exec('npm',['pack','--silent','--pack-destination',dir],{cwd:process.cwd(),timeout:100000});
  const tarball=join(dir,packed.stdout.trim().split('\n').pop());
  const unpack=join(dir,'unpacked');
  await mkdir(unpack);
  await exec('tar',['-xzf',tarball,'-C',unpack]);
  // Stand-in for `npm install`: dependencies resolve from the repo's node_modules; the repo's scripts/ and examples/ stay unreachable.
  await symlink(resolve('node_modules'),join(unpack,'package','node_modules'));
  const {stdout:listing}=await exec('tar',['-tzf',tarball]);
  // The repo-only check keys on scripts/; examples/bench-corpus currently rides along via the "examples" files entry (see SUBTASK-04 Log).
  assert.doesNotMatch(listing,/package\/scripts\//);
  await assert.rejects(cli(['bench','run','--suite','api','--out',join(dir,'o')],{MINIPERF_BENCH_ROOT:''},join(unpack,'package','dist','cli.js')),e=>{
    assert.equal(e.code,1);
    assert.match(e.stderr,/miniperf bench requires a MiniPerf repo checkout/);
    assert.doesNotMatch(e.stderr,/ERR_MODULE_NOT_FOUND|\n\s+at /);
    return true;
  });
});
