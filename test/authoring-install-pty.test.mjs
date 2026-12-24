// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {parse,stringify} from 'yaml';
import {readerEnv} from './helpers-reader.mjs';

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
  const base=(await readerEnv(t)).env;
  for(const [cols,rows] of [[80,24],[160,48]]) {
    const work=join(dir,`w${cols}`);
    await mkdir(work);
    const env={...base,CI:'1',NO_COLOR:'1'};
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
  const base=(await readerEnv(t)).env;
  for(const [cols,rows] of [[80,24],[160,48]]) {
    const work=join(dir,`w${cols}`);
    await mkdir(work);
    const env={...base,NO_COLOR:'1',TERM:'xterm-256color'};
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

// A real model drafts the project. Opt in with an installed, signed-in agent CLI, which needs the real HOME.
const assistant=process.env.MINIPERF_TEST_ASSISTANT;
test('a clean install creates a project from a description with a real model, reviews, applies and runs it in 80x24 and 160x48',
  {skip:skip||!assistant&&'Needs MINIPERF_TEST_ASSISTANT (an installed, signed-in agent CLI)',timeout:400000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-describe-'));
  let hits=[];
  const server=createServer((req,res)=>{hits.push(`${req.method} ${req.url}`);res.end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port;
  const bin=await cleanInstall(dir);
  const model=process.env.MINIPERF_TEST_ASSISTANT_MODEL;
  for(const [cols,rows] of [[80,24],[160,48]]) {
    const work=join(dir,`w${cols}`);
    await mkdir(work);
    const run=async args=>{
      const child=spawn('script',['-qec',`stty cols ${cols} rows ${rows}; "${bin}" ${args}`,'/dev/null'],{cwd:work,env:{...process.env,NO_COLOR:'1'}});
      let out='';
      child.stdout.on('data',chunk=>out+=chunk);
      const [code]=await once(child,'close');
      out=out.replaceAll('\r','');
      assert.equal(code,0,out);
      return out;
    };
    await run(`init --type api --url ${origin}/`);
    const draft=`assistant author --provider ${assistant}${model?` --model ${model}`:''} --describe "One user sends GET /health and then GET /orders once, and both must return 200."`;
    const preview=await run(draft);
    const digest=/"digest":"(sha256:[a-f0-9]+)"/.exec(preview)?.[1];
    assert.ok(digest,preview);
    const reply=await run(`${draft} --send --approve-digest ${digest}`);
    const yaml=reply.slice(reply.indexOf('\n',reply.indexOf('"preview"'))+1).replaceAll('TARGET',origin);
    t.diagnostic(`${cols}x${rows} draft:\n${yaml}`);
    await writeFile(join(work,'draft.yaml'),yaml);
    const author='assistant author --file miniperf.yaml --content "$(cat draft.yaml)"';
    const review=await run(author);
    const base=/"baseDigest":"([^"]+)"/.exec(review)?.[1];
    assert.ok(base,review);
    await run(`${author} --apply --confirm --base-digest ${base}`);
    assert.equal(await readFile(join(work,'miniperf.yaml'),'utf8'),yaml.replace(/\n+$/,''));
    hits=[];
    await run('run miniperf.yaml --output art --plain');
    assert.deepEqual(hits,['GET /health','GET /orders']);
  }
});

test('a clean install previews cost, diffs a compile, tries and adds a tool, streams JSON progress and answers a compile question in 80x24 and 160x48',
  {skip:skip||!chrome&&'Needs MINIPERF_TEST_CHROME',timeout:180000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-workbench-'));
  const server=createServer((req,res)=>{
    if(req.url==='/missing')res.statusCode=404;
    res.setHeader('content-type','text/html');
    res.end(req.url==='/cart'?'<h1>Cart</h1>':'<link rel="icon" href="data:,"><button id="first" onclick="location.href=\'/cart\'">Duplicate</button><button id="second" onclick="location.href=\'/cart\'">Duplicate</button>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const children=[];
  t.after(async()=>{for(const child of children)child.kill();server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const bin=await cleanInstall(dir);
  const base=(await readerEnv(t)).env;
  for(const [cols,rows] of [[80,24],[160,48]]) {
    const work=join(dir,`w${cols}`);
    await mkdir(work);
    const env={...base,NO_COLOR:'1',TERM:'xterm-256color'};
    delete env.CI;
    const tty=args=>{
      const child=spawn('script',['-qec',`stty cols ${cols} rows ${rows}; "${bin}" ${args}`,'/dev/null'],{cwd:work,env});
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
    const run=async(args,expected=0)=>{
      const child=tty(args);
      assert.equal(await child.exit,expected,child.out);
      return child.out.replaceAll('\r','');
    };
    const file=join(work,'miniperf.yaml');
    const project=path=>`version: 1\nscenarios:\n  shop:\n    steps:\n      - ai: Go to ${url}${path}\n`;
    await writeFile(file,project('/a'));
    await writeFile(join(work,'stock.mjs'),'export const lookup=({sku}={})=>({sku,count:3});\n');

    // Plan and provider cost previews send nothing.
    assert.match(await run('plan --explain'),/No request is sent[\s\S]*initial decisions/);
    assert.match(await run('ai probe --provider byo --check compile --endpoint https://model.invalid/v1 --model m --cost-per-request 0.01'),
      /preview[\s\S]*at most USD 0\.01[\s\S]*Repeat with --send/);

    // JSON progress, then the compile diff against a saved bundle.
    assert.match(await run('compile --progress --json'),/^\{"scenario":"shop","path":"steps\[0\]".*"decision":"generated"\}$/m);
    const revision=JSON.parse((await run('project pack miniperf.yaml --json')).trim().split('\n').at(-1)).revision;
    await run(`project pack miniperf.yaml --output before.json --revision ${revision}`);
    await writeFile(file,project('/b'));
    await run('compile');
    const diff=await run('project diff before.json miniperf.yaml --json');
    assert.deepEqual(JSON.parse(diff.trim()).changed,['miniperf.lock.yaml','miniperf.yaml']);

    // Tool add previews, then writes; discovery lists it and try calls it.
    const add='project tools add stock miniperf.yaml --module stock.mjs --function lookup:sku';
    const before=await readFile(file,'utf8');
    assert.match(await run(add),/Preview\. Add --write/);
    assert.equal(await readFile(file,'utf8'),before);
    await run(add+' --write');
    assert.match(await run('project tools miniperf.yaml'),/stock\.lookup\(sku\)/);
    assert.match(await run(`project tools try stock.lookup miniperf.yaml --args '{"sku":"book"}' --trust-tools`),/"count": 3/);
    assert.match(await run('project schema project'),/"\$schema"/);

    // A failing run streams JSON progress and exits non-zero for CI.
    await writeFile(join(work,'failing.yaml'),`version: 1\nscenarios:\n  shop:\n    steps:\n      - if: '1 === 2'\n        then: [{assert: '1 === 1'}]\n      - request: {url: ${url}/missing, status: 200}\n`);
    const failing=tty('run failing.yaml --progress --json --output art');
    assert.notEqual(await failing.exit,0,failing.out);
    assert.match(failing.out,/^\{"journeyOutcome":/m,failing.out);

    // A live compile asks which of two identical buttons to click; the answer is typed.
    // Answering differently the second time gives the compile diff to review against the saved bundle.
    await writeFile(join(work,'ask.yaml'),stringify({version:1,scenarios:{shop:{browser:{executablePath:chrome,timeout:'4s'},
      steps:[{go:url},{id:'choose',ai:'Click Duplicate'},{assertText:{css:'h1',expected:'Cart'}}]}}}));
    const answer=async(id,flags='')=>{
      const ask=tty(`compile ask.yaml --live --ask${flags} --trust-tools`);
      await ask.see(new RegExp(`#${id}[\\s\\S]*[:>?] `));
      ask.type(new RegExp(`(\\d+)[^\\n]*#${id}`).exec(ask.out)[1]+'\r');
      assert.equal(await ask.exit,0,ask.out);
    };
    await answer('first');
    const saved=JSON.parse((await run('project pack ask.yaml --json')).trim().split('\n').at(-1)).revision;
    await run(`project pack ask.yaml --output first.json --revision ${saved}`);
    await answer('second',' --step choose');
    const compiled=await run('project activate first.json ask.yaml --scenario shop --show-source');
    assert.match(compiled,/"before"[\s\S]*#second|"before"[\s\S]*"second"/,compiled);
    assert.match(compiled,/first/);
  }
});

test('a clean install asks a real model to diagnose a saved failing run after an approved preview, in 80x24 and 160x48',
  {skip:skip||!assistant&&'Needs MINIPERF_TEST_ASSISTANT (an installed, signed-in agent CLI)',timeout:300000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-diagnose-'));
  const server=createServer((req,res)=>{res.statusCode=req.url==='/orders'?503:200;res.end(req.url==='/orders'?'PRIVATE-BODY':'ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port;
  const bin=await cleanInstall(dir);
  const model=process.env.MINIPERF_TEST_ASSISTANT_MODEL;
  await writeFile(join(dir,'run.yaml'),`version: 1
scenarios:
  orders:
    steps:
      - request: {url: ${origin}/health, method: GET, status: 200}
      - request: {url: ${origin}/orders, method: GET, status: 200}
`);
  for(const [cols,rows] of [[80,24],[160,48]]) {
    const run=async args=>{
      const child=spawn('script',['-qec',`stty cols ${cols} rows ${rows}; "${bin}" ${args}`,'/dev/null'],{cwd:dir,env:{...process.env,NO_COLOR:'1'}});
      let out='';
      child.stdout.on('data',chunk=>out+=chunk);
      const [code]=await once(child,'close');
      return {code,out:out.replaceAll('\r','')};
    };
    const art=`art${cols}`;
    const failed=await run(`run run.yaml --output ${art} --plain`);
    assert.ok(existsSync(join(dir,art)),failed.out);
    const kpis=(await readdir(join(dir,art))).filter(name=>/^maxoperf-kpis.*\.ldjson$/.test(name));
    assert.equal(kpis.length,1,kpis.join(' '));
    const saved=(await readFile(join(dir,art,kpis[0]),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    const total=outcome=>saved.filter(row=>row.label!=='COMBINED'&&row.sample_kind==='transaction'&&row.outcome===outcome).reduce((sum,row)=>sum+row.count,0);
    const ask=`assistant diagnose --results ${art}/${kpis[0]} --include-result-summary --provider ${assistant}${model?` --model ${model}`:''} --prompt "Which failure category does this run show, and how many samples failed? Answer in one sentence."`;
    const preview=await run(ask);
    assert.equal(preview.code,0,preview.out);
    // The figures shown before sending are the saved ones, and no response body is part of the request.
    const results=JSON.parse(preview.out.slice(0,preview.out.indexOf('\n'))).results.explanation;
    assert.equal(results.all.count,total('all'));
    assert.equal(results.passed.count,total('passed'));
    assert.equal(results.knownFailures,total('all')-total('passed'));
    assert.doesNotMatch(preview.out,/PRIVATE-BODY/);
    const digest=/"digest":"(sha256:[a-f0-9]+)"/.exec(preview.out)?.[1];
    assert.ok(digest,preview.out);
    const refused=await run(`${ask} --send`);
    assert.notEqual(refused.code,0,refused.out);
    assert.match(refused.out,/--approve-digest/);
    const sent=await run(`${ask} --send --approve-digest ${digest}`);
    assert.equal(sent.code,0,sent.out);
    const reply=sent.out.split('\n').slice(2).join('\n').trim();
    t.diagnostic(`${cols}x${rows} reply: ${reply}`);
    // The body-free summary carries the category and counts, never the request path.
    assert.match(reply,/assertion/i);
    assert.match(reply,/\b(1|one)\b/i);
  }
});
