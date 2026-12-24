// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const skip=process.platform!=='linux'?'Needs script(1) from Linux':!process.env.MINIPERF_K6_PATH&&'Set MINIPERF_K6_PATH';

test('run --executor keeps the live dashboard of a script run open until q',{skip,timeout:60000},async t=>{
  const server=createServer((req,res)=>res.end('ok'));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const dir=await mkdtemp(join(tmpdir(),'native-view-'));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  await writeFile(join(dir,'api.yaml'),`version: 1
execution:
  - {executor: http, scenario: s, concurrency: 1, iterations: 3}
scenarios:
  s:
    steps:
      - request: {url: 'http://127.0.0.1:${server.address().port}/', status: 200}
`);
  // script gives the CLI a terminal on both ends. In CI the finished dashboard closes by itself, so this run is outside CI.
  const child=spawn('script',['-qfec',`stty cols 100 rows 30; exec '${process.execPath}' '${resolve('dist/cli.js')}' run api.yaml --executor k6 --allow-generated`,'/dev/null'],
    {cwd:dir,env:{...process.env,CI:'',TERM:'xterm-256color'}});
  t.after(()=>child.kill('SIGKILL'));
  let screen='';
  child.stdout.on('data',chunk=>{screen+=chunk;});
  const exit=once(child,'exit');
  while(!/COMPLETED/.test(screen)){
    assert.equal(child.exitCode,null,'the run ended before the dashboard was finished:\n'+screen);
    await new Promise(done=>setTimeout(done,100));
  }
  await new Promise(done=>setTimeout(done,500));
  assert.equal(child.exitCode,null,'the finished dashboard closed by itself');
  child.stdin.write('q');
  assert.equal((await exit)[0],0);
  assert.match(screen,/PASS · k6 · 3 requests/);
});
