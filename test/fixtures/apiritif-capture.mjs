import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir,readdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';

const script=`import os
import socket
import apiritif
import requests
import pytest
from apiritif.http import ConnectionError
origin = os.environ['FIXTURE_ORIGIN']

def test_network():
    assert apiritif.http.get(origin+'/ok').status_code == 200
    assert apiritif.http.get(origin+'/redirect').status_code == 404
    with socket.socket() as bound:
        bound.bind(('127.0.0.1',0))
        url = 'http://127.0.0.1:%s/transport' % bound.getsockname()[1]
        with pytest.raises(ConnectionError):
            apiritif.http.get(url)
    with requests.Session() as session, session.send(request=requests.Request('GET',origin+'/stream').prepare(),stream=True) as response:
        assert not response._content_consumed
        assert response.raw.read() == b'fixture stream body'
    apiritif.http.get(origin+'/caller-finished')

def test_content():
    apiritif.http.get(origin+'/assert').assert_in_body('expected-other-text')
`;

export async function runApiritifCapture(dir,kind,capture) {
  const temp=join(dir,'private-tmp'),artifacts=join(dir,'artifacts');
  await mkdir(temp,{recursive:true});
  const target=[];
  const server=createServer(async (req,res)=>{
    for await(const _ of req) { /* consume the workload request */ }
    const status={'/missing':404,'/redirect':302,'/stream':503,'/runtime-secret-marker':503}[req.url] ?? 200;
    target.push([req.url,status]);
    const secret='raw-private-'+'header';
    if (status===302) {res.writeHead(302,{Location:'/missing','Content-Length':0});res.end();return;}
    const body=req.url==='/stream' ? 'fixture stream body' : JSON.stringify({public:req.url,password:'raw-private-'+'password'});
    res.writeHead(status,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),'Set-Cookie':'token='+secret});res.end(body);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    const origin='http://127.0.0.1:'+server.address().port;
    const project=join(dir,'case.json'),authored=join(dir,'test_script.py');
    await writeFile(authored,script);
    await writeFile(project,JSON.stringify({settings:{'artifacts-dir':artifacts,captureErrorBodies:capture},
      modules:{apiritif:{command:process.env.MINIPERF_TEST_APIRITIF_PYTEST,...(kind==='isolated'&&{caseIsolation:true})}},
      execution:{executor:'apiritif',scenario:'journey','scenario-id':'scn-0000000001','scenario-ref':'checkout',...(kind==='generated'&&{concurrency:2,iterations:1})},
      scenarios:{journey:kind==='private' ? {requests:[origin+'/${MAXOPERF_RUNTIME__EXPR_FIXTURE}']} : kind==='generated' ? {requests:[origin+'/ok',origin+'/redirect']} : {script:authored}}}));
    let exit=0;
    try {
      await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n',project],{cwd:dir,env:{...process.env,HOME:dir,TMPDIR:temp,FIXTURE_ORIGIN:origin,MAXOPERF_RUNTIME__EXPR_FIXTURE:'runtime-secret-marker'},timeout:45000});
    } catch (e) {if(typeof e.code!=='number') throw e; exit=e.code;}
    const paths=await readdir(artifacts);
    const file=paths.find(f=>f.startsWith('maxoperf-error-bodies.'));
    const items=file ? JSON.parse(await readFile(join(artifacts,file),'utf8')) : [];
    const jsonRows=async name=>(await readFile(join(artifacts,name),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    const cases=await jsonRows('maxoperf-kpis.ldjson');
    const sums={all:0,passed:0};
    for (const row of cases) if(row.label==='COMBINED'&&row.sample_kind==='transaction'&&Object.hasOwn(sums,row.outcome)) sums[row.outcome]+=row.count;
    const errors=errorTotals(await jsonRows('maxoperf-errors.ldjson'));
    const evidence=items.filter(x=>x.role==='first').map(x=>({
      source:x.capture_source,scenario:x.scenario_id,ref:x.scenario_ref,label:x.request.url ? new URL(x.sample_label).pathname : x.sample_label,
      path:x.request.url ? new URL(x.request.url).pathname : null,code:x.response_code,status:x.response.status,available:x.response.body_availability,
      response:x.response.body_text,cookie:Object.entries(x.response.headers).find(([name])=>name.toLowerCase()==='set-cookie')?.[1]??null,
      duration:x.duration_ms,hasMeasuredTimestamp:Number.isSafeInteger(x.timestamp)&&x.timestamp>0,
    })).sort((a,b)=>a.path.localeCompare(b.path));
    const text=await Promise.all(paths.filter(p=>/\.(?:json|ldjson|log|yml)$/.test(p)).map(p=>readFile(join(artifacts,p),'utf8')));
    return {kind,capture,exit,sums,errors,target:target.sort(),evidence,roles:items.length,workDirectories:(await readdir(temp)).filter(n=>n.startsWith('miniperf-')),
      runtimeValueInArtifacts:text.some(s=>s.includes('runtime-secret-marker')),rawResponseSecretsInArtifacts:text.some(s=>s.includes('raw-private-header')||s.includes('raw-private-password'))};
  } finally {server.closeAllConnections();await new Promise(done=>server.close(done));}
}

// Independent runs can straddle different one-second LDJSON boundaries.
export function errorTotals(rows) {
  const sums=new Map();
  for(const {label,errorType:type,sample_count:count} of rows){
    if(label==='COMBINED')continue;
    const key=JSON.stringify([label,type]);
    const total=sums.get(key)??{label,type,count:0};
    total.count+=count;
    sums.set(key,total);
  }
  return [...sums.keys()].sort().map(key=>sums.get(key));
}
