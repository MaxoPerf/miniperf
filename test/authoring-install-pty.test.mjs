import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const skip=process.platform!=='linux'&&'Needs script(1) for a controlling terminal';

// Clean install of the packed CLI, then the keyboard and agent authoring commands in compact and wide terminals.
test('a clean install authors, checks, extracts, watches and serves a project in 80x24 and 160x48 terminals',{skip,timeout:120000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-authoring-'));
  const server=createServer((_,res)=>res.end('ok'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port+'/health';
  const install=join(dir,'install');
  await mkdir(install);
  await writeFile(join(install,'package.json'),'{"name":"consumer","version":"1.0.0","private":true}');
  const pack=cwd=>join(dir,execFileSync('npm',['pack','--silent','--ignore-scripts','--pack-destination',dir],{cwd,encoding:'utf8'}).trim());
  execFileSync('npm',['install','--prefer-offline','--ignore-scripts','--no-audit','--no-fund',pack(resolve('packages/sdk')),pack(resolve('.'))],{cwd:install});
  const bin=join(install,'node_modules','.bin','miniperf');
  assert.ok(existsSync(bin));
  for(const [cols,rows] of [[80,24],[160,48]]) {
    const work=join(dir,`w${cols}`);
    await mkdir(work);
    const env={...process.env,HOME:work,CI:'1',NO_COLOR:'1'};
    const tty=(args,{signal}={})=>spawn('script',['-qec',`stty cols ${cols} rows ${rows}; "${bin}" ${args}`,'/dev/null'],{cwd:work,env,signal});
    const run=async args=>{
      const child=tty(args);let out='';
      child.stdout.on('data',chunk=>out+=chunk);
      const [code]=await once(child,'exit');
      return {code,out};
    };
    const init=await run('init --type api --url '+url);
    assert.equal(init.code,0,init.out);
    assert.match(init.out,/Created .*miniperf\.yaml/);
    const file=join(work,'miniperf.yaml');
    await writeFile(file,`version: 1
execution:
  - {scenario: smoke, executor: http}
scenarios:
  smoke:
    steps:
      - request: {url: ${url}}
      - request: {url: ${url}/second}
`);
    const check=await run('check miniperf.yaml');
    assert.equal(check.code,0,check.out);
    assert.match(check.out,/OK .*miniperf\.yaml/);
    const doctor=await run('doctor');
    assert.equal(doctor.code,0,doctor.out);
    assert.match(doctor.out,/\[ok\] project/);
    const extract=await run('flow extract miniperf.yaml --scenario smoke --steps 1-2 --name pair --write');
    assert.equal(extract.code,0,extract.out);
    assert.match(await readFile(file,'utf8'),/pair/);
    const after=await run('check miniperf.yaml');
    assert.equal(after.code,0,after.out);
    // watch re-checks on a change and stays running until interrupted.
    const watch=tty('watch check miniperf.yaml');let seen='';
    watch.stdout.on('data',chunk=>seen+=chunk);
    const exited=once(watch,'exit');
    for(let i=0;i<100&&!/OK .*miniperf\.yaml/.test(seen);i++)await new Promise(done=>setTimeout(done,100));
    assert.match(seen,/OK .*miniperf\.yaml/);
    watch.kill('SIGINT');
    await exited;
    // The language server speaks framed JSON-RPC over plain pipes, whatever the terminal size.
    const lsp=spawn(bin,['lsp','--stdio'],{cwd:work,env,stdio:['pipe','pipe','ignore']});
    const body=JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{processId:null,rootUri:null,capabilities:{}}});
    let reply='';
    lsp.stdout.on('data',chunk=>reply+=chunk);
    lsp.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    for(let i=0;i<100&&!reply.includes('"capabilities"');i++)await new Promise(done=>setTimeout(done,100));
    assert.match(reply,/"id":1[\s\S]*"capabilities"/);
    lsp.kill('SIGTERM');
    await once(lsp,'exit');
  }
});
