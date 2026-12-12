import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

async function fixture(t) {
  const cwd=await mkdtemp(join(process.cwd(),'.journey-'));
  const traffic=[];
  const server=createServer((req,res)=>{
    traffic.push([req.url,req.headers['x-source']]);
    if(req.url==='/new') res.end('{"id":"product"}');
    else if(req.url==='/product') res.end('<button onclick="this.textContent=123">Buy</button>');
    else {res.statusCode=404;res.end('missing');}
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.close();await rm(cwd,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,timeout:30000});
  const put=(name,obj)=>writeFile(join(cwd,name),typeof obj==='string'?obj:stringify(obj));
  return {base,traffic,cli,cwd,put};
}

test('multiple users, flow, real tool, request extraction and LDJSON survive CLI dispatch',async t=>{
  const {base,cli,cwd,traffic,put}=await fixture(t);
  await put('shop.mjs','export function path({id}) { return id; }');
  await put('order.yaml',{steps:[
    {request:{url:base+'/new',extract:{id:'$.id'}}},
    {call:'shop.path',with:{id:'${id}'},save:'product'},
    {request:{url:base+'/${product}',assert:{status:200}}}
  ]});
  await put('miniperf.yaml',{tools:{shop:'./shop.mjs'},headers:{'X-Source':'${user.id}-${iteration.id}'},
    execution:[{scenario:'cart',concurrency:2,iterations:2}],
    scenarios:{cart:{steps:[{transaction:'Shop',steps:[{use:'./order.yaml'}]}]}}});
  await assert.rejects(cli('run'),/trust-tools/);
  assert.equal(traffic.length,0);
  const {stdout}=await cli('run','--trust-tools','--json','--output','out');
  assert.equal(JSON.parse(stdout).completed,4);
  assert.equal(traffic.length,8);
  assert.deepEqual(traffic.filter(([url])=>url==='/product').map(([,h])=>h).sort(),['1-1','1-2','2-1','2-2']);
  const file=(await readdir(join(cwd,'out'))).find(f=>f.startsWith('maxoperf-kpis'));
  const rows=(await readFile(join(cwd,'out',file),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(r=>r.label==='Shop'));
});

test('compiled AI steps operate on the live page of the HTTP journey', {skip:!process.env.MINIPERF_TEST_CHROME},async t=>{
  const {base,cli,traffic,put}=await fixture(t);
  await put('miniperf.yaml',{browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{steps:[
      {request:{url:base+'/new',extract:{id:'$.id'}}},
      {go:base+'/${id}',headers:{'X-Source':'browser'}},{ai:'Click CSS button'},{assertText:{css:'button',expected:'123'}}
    ]}}});
  await cli('compile');
  assert.equal(traffic.length,0);
  await cli('run','--frozen','--trust-tools');
  assert.ok(traffic.some(([url,header])=>url==='/product'&&header==='browser'));
});
