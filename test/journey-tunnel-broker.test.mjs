// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer as httpsServer} from 'node:https';
import {createServer} from 'node:net';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {libraryRequest} from '../examples/api/journey/server.mjs';

const exec=promisify(execFile);

// Trust only our short-lived test CA in the worker's private Chrome profile.
// Node's request step and Chrome's navigation must both verify the TLS endpoint.
async function gateway(t,root,env,visits){
  const nss=join(root,'.pki','nssdb');
  await mkdir(nss,{recursive:true});
  const run=(cmd,...args)=>exec(cmd,args,{cwd:root,env,timeout:5000});
  await run('openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=MiniPerf test root','-addext','basicConstraints=critical,CA:TRUE',
    '-keyout','ca.key','-out','ca.pem');
  await run('openssl','req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=127.0.0.1',
    '-keyout','gateway.key','-out','gateway.csr');
  await writeFile(join(root,'extensions'),'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  await run('openssl','x509','-req','-in','gateway.csr','-CA','ca.pem','-CAkey','ca.key',
    '-CAcreateserial','-days','1','-extfile','extensions','-out','gateway.pem');
  await run('certutil','-N','-d','sql:'+nss,'--empty-password');
  await run('certutil','-A','-d','sql:'+nss,'-n','gateway','-t','C,,','-i','ca.pem');
  const server=httpsServer({
    key:await readFile(join(root,'gateway.key')),cert:await readFile(join(root,'gateway.pem')),
  },(req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    visits.push([req.url,req.headers['x-reader']]);
    libraryRequest(req,res);
  });
  t.after(()=>{server.closeAllConnections();server.close();});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'https://127.0.0.1:'+server.address().port;
}

test('managed tunnel routing never expands the frozen runtime broker origin grant',{
  skip:process.platform!=='linux'||!process.env.MINIPERF_TEST_CHROME,
  timeout:75000,
},async t=>{
  const root=await mkdtemp(resolve('.tunnel-broker-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const env={...process.env,HOME:root,XDG_CONFIG_HOME:join(root,'.config'),
    XDG_CACHE_HOME:join(root,'.cache'),XDG_DATA_HOME:join(root,'.local','share')};
  const visits=[],frames=[];
  const target=await gateway(t,root,env,visits);
  const manifest=join(root,'assignment.json');
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[{
    executor:'journey',scenarioRef:'reserve',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001',
  }]}));
  const yaml=await readFile('examples/api/journey/managed-reservation.yaml','utf8');
  await writeFile(join(root,'shop.yaml'),yaml.replaceAll('${env.SITE}','${tunnel.shop-api}'));
  const cli=resolve('dist/cli.js');
  await exec(process.execPath,[cli,'compile','shop.yaml'],{cwd:root,env,timeout:10000});

  const socketPath=join(root,'broker');
  let approved='https://127.0.0.1';
  const broker=createServer(socket=>{
    socket.on('error',()=>socket.destroy());
    createInterface({input:socket}).on('line',line=>{
      const frame=JSON.parse(line);
      frames.push(frame);
      const reply=frame.operation==='evaluate'?{decision:{
        schemaVersion:2,observationId:frame.body.observation.observationId,kind:'assertion',outcome:'pass',
      }}:frame.operation==='complete'?{accepted:true}:{
        schemaVersion:2,runId:'run',runnerId:'worker',
        node:{id:frame.stepId,mode:'assert',op:'assert',refs:[],origins:[approved]},
      };
      socket.write(JSON.stringify(reply)+'\n');
    });
  });
  t.after(()=>broker.close());
  broker.listen(socketPath);
  await once(broker,'listening');
  const run=out=>exec(process.execPath,[cli,'run','shop.yaml','--frozen','--json','--output',out],{
    cwd:root,timeout:25000,env:{
      ...env,NODE_EXTRA_CA_CERTS:join(root,'ca.pem'),
      MAXOPERF_RUN_ID:'run',MAXOPERF_RUNNER_ID:'worker',MAXOPERF_SCENARIO_MANIFEST:manifest,
      MAXOPERF_RUNTIME_AI_SOCKET:socketPath,MAXOPERF_RUNTIME_AI_HANDSHAKE:'a'.repeat(64),
      MAXOPERF_PUBLIC_ENV:JSON.stringify({READER:'reader-sentinel'}),
      MAXOPERF_TUNNEL_ORIGINS:JSON.stringify({'shop-api':target}),
    },
  });
  const visit=[['/api/books','reader-sentinel'],['/record',undefined]];
  await assert.rejects(run('denied'),/RUNTIME_AI_NOT_AUTHORIZED/);
  assert.deepEqual(visits,visit);
  assert.deepEqual(frames.map(f=>f.operation),[undefined]);
  assert.deepEqual(Object.keys(frames[0]).sort(),['browserId','handshake','schemaVersion','stepId']);
  approved=target;
  const {stdout}=await run('approved');
  assert.equal(JSON.parse(stdout).completed,1);
  assert.deepEqual(visits,[...visit,...visit]);
  assert.deepEqual(frames.map(f=>f.operation),[undefined,undefined,'evaluate','complete']);
  assert.equal(frames[0].stepId,frames[1].stepId);
  assert.equal(frames[2].origin,target);
  assert.deepEqual(frames[2].body.values,{});
  assert.equal(frames[3].origin,target);
  assert.equal(frames[3].body.outcome,'passed');
  assert.doesNotMatch(JSON.stringify(frames)+stdout,/reader-sentinel/);
});
