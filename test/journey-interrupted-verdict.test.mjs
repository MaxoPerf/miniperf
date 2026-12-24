// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const exec=promisify(execFile);
const cli=resolve('dist/cli.js');

test('an interrupted journey run leaves an interrupted verdict that inspect reads',{timeout:60000,skip:process.platform==='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jv-'));
  const hits=[];
  const server=createServer(request=>hits.push(request.url)); // Never answers, so the run is still active.
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  await writeFile(join(dir,'miniperf.yaml'),stringify({execution:[{scenario:'slow',executor:'http'}],
    scenarios:{slow:{steps:[{request:{url:'http://127.0.0.1:'+server.address().port+'/hang',timeout:'30s'}}]}}}));
  const child=spawn(process.execPath,[cli,'run','--plain','--output','out'],{cwd:dir,stdio:'ignore'});
  const exited=once(child,'exit');
  for(let i=0;i<200&&!hits.length;i++)await new Promise(done=>setTimeout(done,50));
  assert.equal(hits.length,1);
  child.kill('SIGINT');
  const [code]=await exited;
  assert.notEqual(code,0);
  const verdict=JSON.parse((await exec(process.execPath,[cli,'inspect',join(dir,'out')],{timeout:30000})).stdout).run_verdict;
  assert.deepEqual([verdict.status,verdict.exit_code,verdict.reason],['interrupted',1,'interrupt']);
});
