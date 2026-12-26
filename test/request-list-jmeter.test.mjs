// tier: e2e
// One request list on JMeter and on the MiniPerf engine: the server sees the same requests, and each label has the same results.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';

const cli=resolve('dist/cli.js');
const csv='name,qty\nada,1\n"lee, jr",2\nsam,3\n';
const cases={
  'requests, bodies, headers, cookies and a failed status':[{'store-cookie':true,headers:{'X-All':'each'},requests:[
    {url:'/login',label:'Login','extract-jsonpath':{id:'$.id',missing:'$.nothing'},'extract-regexp':{word:'"name":"(\\w+)"'}},
    {url:'/who?id=${id}&m=${missing}&w=${word}',label:'Who'},
    {if:'"${id}" == "17"',then:[{url:'/same',label:'Same'}],else:[{url:'/other',label:'Other'}]},
    {if:"'${word}' != 'ada'",then:[{url:'/not',label:'Not'}]},
    {url:'/boom',label:'Boom'},
    {url:'/form',label:'Form',method:'POST',body:{a:'1',b:'x y'}},
    {url:'/raw',label:'Raw',method:'PUT',body:'hello ${id}',headers:{'Content-Type':'text/plain','X-One':'${word}'}},
    {url:'/moved',label:'Moved'},
    {url:'/last',label:'Last',method:'DELETE'},
  ]},{concurrency:2,iterations:2}],
  'checks':[{requests:[
    {url:'/a',label:'Text',assert:[{contains:['ada']}]},
    {url:'/a',label:'No text',assert:[{contains:['absent']}]},
    {url:'/a',label:'Not',assert:[{contains:['absent'],not:true}]},
    {url:'/a',label:'Pattern',assert:[{contains:['na.e'],regexp:true}]},
    {url:'/a',label:'Code',assert:[{contains:['200'],subject:'http-code'}]},
    {url:'/a',label:'Wrong code',assert:[{contains:['201'],subject:'http-code'}]},
    {url:'/a',label:'Header',assert:[{contains:['application/json'],subject:'headers'}]},
    {url:'/a',label:'Path','assert-jsonpath':[{jsonpath:'$.id','expected-value':'17',validate:true}]},
    {url:'/a',label:'Wrong path','assert-jsonpath':[{jsonpath:'$.id','expected-value':'18',validate:true}]},
    {url:'/a',label:'No path','assert-jsonpath':[{jsonpath:'$.nothing'}]},
  ]},{concurrency:1,iterations:2}],
  'data, transaction, condition, loop and another scenario':[{'data-sources':[{path:'people.csv',loop:false,quoted:true}],requests:[
    {url:'/who',label:'Who',body:{name:'${name}',qty:'${qty}'},method:'POST'},
    {transaction:'Buy',do:[{url:'/buy/${qty}',label:'Buy one'},{url:'/pay',label:'Pay'}]},
    {if:'"${name}" == "ada"',then:[{url:'/then',label:'Then'}],else:[{url:'/else',label:'Else'}]},
    {loop:2,do:[{url:'/twice',label:'Twice'}]},
    {'include-scenario':'inner'},
  ]},{concurrency:1,iterations:5}],
};

async function run(t,scenario,load,executor){
  const dir=await mkdtemp(join(tmpdir(),'list-'+executor+'-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{
    let body='';
    req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{
      const header=name=>req.headers[name]??'';
      // JMeter names a form type on a DELETE without a body. That type says nothing, so only the type of a body counts.
      hits.push([req.method,req.url,body,header('cookie'),header('x-all'),header('x-one'),body?header('content-type').split(';')[0]:''].join(' | '));
      if(req.url==='/moved')return res.writeHead(302,{location:'/target'}).end();
      res.writeHead(req.url==='/boom'?500:200,{'content-type':'application/json',...(req.url==='/login'&&{'set-cookie':'sid=1; Path=/'})}).end('{"id":17,"name":"ada"}');
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  await writeFile(join(dir,'people.csv'),csv);
  await writeFile(join(dir,'list.yaml'),stringify({...(executor==='jmeter'&&{settings:{'artifacts-dir':'out'}}),execution:[{executor,scenario:'s',...load}],
    scenarios:{s:{'default-address':'http://127.0.0.1:'+server.address().port,...scenario},inner:{requests:[{url:'/inner',label:'Inner'}]}}}));
  const child=spawn(process.execPath,[cli,'run','list.yaml',...(executor==='miniperf'?['--output','out']:[])],{cwd:dir,stdio:['ignore','pipe','pipe']});
  let log='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>log+=chunk);
  const [code]=await once(child,'exit');
  const names=await readdir(join(dir,'out')).catch(()=>[]);
  const kpis=names.find(name=>name==='maxoperf-kpis.ldjson');
  assert.ok(kpis,executor+' wrote no results: '+log.slice(-1500));
  const labels={};
  for(const line of (await readFile(join(dir,'out',kpis),'utf8')).split('\n').filter(Boolean)){
    const row=JSON.parse(line);
    if(row.sample_kind!=='transaction'||row.outcome!=='all')continue;
    const at=labels[row.label]??={passed:0,failed:0};
    at.passed+=row.succ;at.failed+=row.fail;
  }
  return {code,hits:hits.sort(),labels:Object.fromEntries(Object.entries(labels).sort()),log};
}

for(const [name,[scenario,load]] of Object.entries(cases))
  test('JMeter and the MiniPerf engine agree: '+name,{timeout:180000,skip:!process.env.MINIPERF_JMETER_PATH&&'MINIPERF_JMETER_PATH is not set'},async t=>{
    const old=await run(t,scenario,load,'jmeter'),now=await run(t,scenario,load,'miniperf');
    assert.ok(old.hits.length>4,old.log.slice(-1500));
    assert.deepEqual(now.hits,old.hits);
    assert.deepEqual(now.labels,old.labels);
    assert.equal(now.code,old.code);
  });
