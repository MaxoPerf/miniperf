// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {loadInspection} from '../dist/inspect.js';

const k6=process.env.MINIPERF_K6_PATH;

test('native k6 scenarios failing at the same time keep their own first, last and recent exchanges',
  {skip:!k6&&'set MINIPERF_K6_PATH to real k6',timeout:240000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'concurrent-native-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  // What the target really received and answered, per scenario.
  const served={cart:[],pay:[]},order=[];
  const server=createServer((req,res)=>{
    const name=req.url.slice(1),status=name==='cart'?500:503,body=`${name} failure ${served[name].length}`;
    served[name].push({method:req.method,status,body});order.push(name);
    setTimeout(()=>{res.writeHead(status,{'content-type':'text/plain'});res.end(body);},150);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin=`http://127.0.0.1:${server.address().port}`;
  const names=['cart','pay'];
  await writeFile(join(cwd,'test.json'),JSON.stringify({
    settings:{'artifacts-dir':'out'},modules:{k6:{path:k6}},
    execution:names.map(name=>({executor:'k6',scenario:name,iterations:8,concurrency:1})),
    scenarios:Object.fromEntries(names.map(name=>[name,{requests:[{url:`${origin}/${name}`,method:name==='pay'?'POST':'GET',label:name,...(name==='pay'&&{body:'order'})}]}])),
  }));
  const child=spawn(process.execPath,[resolve('dist/cli.js'),'test.json'],{cwd,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
  await once(child,'close');
  assert.deepEqual([served.cart.length,served.pay.length],[8,8],output);
  assert.ok(order.lastIndexOf('cart')>order.indexOf('pay')&&order.lastIndexOf('pay')>order.indexOf('cart'),'the scenarios overlapped');
  const {evidence}=await loadInspection(join(cwd,'out'));
  for(const name of names) {
    const own=evidence.filter(item=>item.sample_label===name).sort((a,b)=>a.role_index-b.role_index);
    const sent=served[name];
    const bodies=role=>own.filter(item=>item.role===role).map(item=>item.response.body_text);
    assert.deepEqual(bodies('first'),[sent[0].body]);
    assert.deepEqual(bodies('last'),[sent[7].body]);
    assert.deepEqual(bodies('last_n'),sent.slice(3).map(row=>row.body));
    assert.ok(own.every(item=>item.executor==='k6'&&item.request.method===sent[0].method&&item.response.status===sent[0].status&&
      item.response.body_bytes===Buffer.byteLength(item.response.body_text)&&!item.response.body_truncated));
    assert.equal(new Set(own.map(item=>item.scenario_id)).size,1);
  }
  assert.equal(new Set(evidence.map(item=>item.scenario_id)).size,2);
});
