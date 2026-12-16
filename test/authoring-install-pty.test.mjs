import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {parse,stringify} from 'yaml';

const skip=process.platform!=='linux'&&'Needs script(1) for a controlling terminal';

async function cleanInstall(dir) {
  const install=join(dir,'install');
  await mkdir(install);
  await writeFile(join(install,'package.json'),'{"name":"consumer","version":"1.0.0","private":true}');
  const pack=cwd=>join(dir,execFileSync('npm',['pack','--silent','--ignore-scripts','--pack-destination',dir],{cwd,encoding:'utf8'}).trim());
  execFileSync('npm',['install','--prefer-offline','--ignore-scripts','--no-audit','--no-fund',pack(resolve('packages/sdk')),pack(resolve('.'))],{cwd:install});
  const bin=join(install,'node_modules','.bin','miniperf');
  assert.ok(existsSync(bin));
  return bin;
}

// Clean install of the packed CLI, then the keyboard and agent authoring commands in compact and wide terminals.
test('a clean install authors, checks, extracts, watches and serves a project in 80x24 and 160x48 terminals',{skip,timeout:120000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-authoring-'));
  const server=createServer((_,res)=>res.end('ok'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port+'/health';
  const bin=await cleanInstall(dir);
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

const chrome=process.env.MINIPERF_TEST_CHROME;
const xvfb=existsSync('/usr/bin/xvfb-run')?'xvfb-run -a ':'';
const browserSkip=skip||(!chrome||!xvfb&&!process.env.DISPLAY)&&'Needs MINIPERF_TEST_CHROME and xvfb-run or a display';

// Recording needs a headed browser. The clicks arrive over CDP, everything else is typed into the terminal.
test('a clean install records, inspects a live browser, replays a failure, repairs and resumes by keyboard in 80x24 and 160x48',{skip:browserSkip,timeout:240000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-keyboard-'));
  const server=createServer((_,res)=>{
    res.setHeader('content-type','text/html');
    res.end(`<link rel="icon" href="data:,"><button onclick="document.getElementById('out').textContent='Submitted'">Submit</button><p id="out">Idle</p>`);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const children=[];
  t.after(async()=>{for(const child of children)child.kill();server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port+'/';
  const bin=await cleanInstall(dir);
  for(const [cols,rows] of [[80,24],[160,48]]) {
    const work=join(dir,`w${cols}`);
    await mkdir(work);
    const env={...process.env,HOME:work,NO_COLOR:'1',TERM:'xterm-256color'};
    delete env.CI;
    const tty=(args,display='')=>{
      const child=spawn('script',['-qec',`stty cols ${cols} rows ${rows}; ${display}"${bin}" ${args}`,'/dev/null'],{cwd:work,env});
      children.push(child);
      let out='';
      child.stdout.on('data',chunk=>out+=chunk);
      const exit=once(child,'close').then(([code])=>code);
      const see=async pattern=>{
        for(let i=0;i<300&&!pattern.test(out)&&child.exitCode===null;i++)await delay(100);
        assert.match(out,pattern);
      };
      return {see,exit,type:keys=>child.stdin.write(keys),get out(){return out;}};
    };

    const probe=createServer().listen(0,'127.0.0.1');
    await once(probe,'listening');
    const {port}=probe.address();
    probe.close();
    const browser=join(work,'chrome-with-cdp');
    await writeFile(browser,`#!/bin/sh\nexec "${chrome}" --remote-debugging-port=${port} "$@"\n`,{mode:0o755});
    const record=tty(`record ${url} --output journey.yaml --executable "${browser}"`,xvfb);
    await record.see(/Recording\. Press Enter/);
    const driver=await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const page=driver.contexts().flatMap(context=>context.pages()).find(page=>page.url()===url);
    await page.getByRole('button').click();
    await page.getByText('Submitted').waitFor();
    record.type('\r');
    await record.see(/Saved 2 steps to .*journey\.yaml/);
    assert.equal(await record.exit,0,record.out);
    await driver.close();

    // Live inspection: pause before the click, read variables and network, then resume.
    const live=tty('run journey.yaml --break 2');
    await live.see(/break > /);
    live.type('v\r');
    await live.see(/No variables[\s\S]*break > [\s\S]*No variables/);
    live.type('n\r');
    await live.see(/GET http:\/\/127\.0\.0\.1:\d+\/ 200/);
    live.type('c\r');
    assert.equal(await live.exit,0,live.out);

    const file=join(work,'journey.yaml');
    const project=parse(await readFile(file,'utf8'));
    project.scenarios.recorded.steps.push({assertText:{locators:[{by:'id',value:'out'}],expected:'Confirmed'}});
    const broken=stringify(project);
    await writeFile(file,broken);
    const failed=tty('run journey.yaml --output art --plain');
    assert.notEqual(await failed.exit,0,failed.out);

    // Reviewed failure replay: the saved run, its original verdict and the failed step.
    const replay=tty('inspect art --show-evidence');
    await replay.see(/SAVED[\s\S]*FAILED/);
    replay.type('\r');
    await replay.see(/Errors at this step|Errors and exchange/);
    replay.type('q');
    assert.equal(await replay.exit,0,replay.out);

    // Repair: preview writes nothing, apply needs the reviewed digest.
    await writeFile(join(work,'fixed.yaml'),broken.replace('Confirmed','Submitted'));
    const author='assistant author --file journey.yaml --content "$(cat fixed.yaml)"';
    const preview=tty(author);
    assert.equal(await preview.exit,0,preview.out);
    assert.equal(await readFile(file,'utf8'),broken);
    const digest=/"baseDigest":"([^"]+)"/.exec(preview.out)?.[1];
    assert.ok(digest,preview.out);
    const apply=tty(`${author} --apply --confirm --base-digest ${digest}`);
    assert.equal(await apply.exit,0,apply.out);
    assert.match(await readFile(file,'utf8'),/Submitted/);

    // Step once from the first action, then resume to a passing run.
    const resumed=tty('run journey.yaml --break 2');
    await resumed.see(/break > /);
    resumed.type('s\r');
    await resumed.see(/before step 3/);
    resumed.type('c\r');
    assert.equal(await resumed.exit,0,resumed.out);
  }
});
