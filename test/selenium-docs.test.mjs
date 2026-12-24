// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';

const {MINIPERF_TEST_SELENIUM_PYTEST:command,MINIPERF_TEST_CHROME:chromeBinary,MINIPERF_TEST_CHROMEDRIVER:driverPath}=process.env;
test('the Selenium reference captures Cart after the CSS fallback', {
  timeout:60000,skip:!(command && chromeBinary && driverPath) && 'Set pytest, Chrome and driver paths',
},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'selenium-docs-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  let visits=0;
  const server=createServer((req,res)=>{
    if(req.url==='/cart') visits++;
    res.writeHead(200,{'content-type':'text/html'});
    res.end(req.url==='/books'?'<button class="cart" onclick="location.href=\'/cart\'">Open cart</button>':'<title>Cart</title>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const article=JSON.parse(await readFile('site/ref/executors.json','utf8')).selenium;
  const sample=article.split('```yaml\n').slice(1).map(block=>block.split('```')[0]).find(block=>block.includes('screenshot(cart.png)'));
  assert.ok(sample);
  const local=sample.replace('http://localhost:8080','http://127.0.0.1:'+server.address().port)
    .replace('headless: true',Object.entries({headless:true,noSandbox:true,command,chromeBinary,driverPath})
      .map(([k,v])=>k+': '+JSON.stringify(v)).join('\n    '));
  await writeFile(join(cwd,'cart.yaml'),local);
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','cart.yaml'],{cwd,signal:t.signal,env:{...process.env,HOME:cwd}});
  assert.equal(visits,1);
  const captures=(await readdir(cwd,{recursive:true})).filter(file=>file.endsWith('cart.png'));
  assert.equal(captures.length,1);
  assert.match(captures[0],/selenium-screenshots-/);
  assert.equal((await readFile(join(cwd,captures[0]))).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
});
