/** Qualify a local compiler with delayed effects, then run its reviewed lock in Chrome. */
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {parse} from 'yaml';
import {compileJourney,createJourneyProvider,runJourney} from '@maxoperf/miniperf';

const [endpoint,model]=process.argv.slice(2);
if(!endpoint||!model)throw Error('Usage: node scripts/ci/wait-journey.mjs http://127.0.0.1:8080/v1 MODEL');
const signal=AbortSignal.timeout(90000);
const compileProvider=createJourneyProvider({signal,provider:'local',model,endpoint});
const dir=await mkdtemp(join(process.cwd(),'.wait-'));
const visits=[];
const server=createServer((req,res)=>{
  if(req.url==='/favicon.ico')return res.writeHead(204).end();
  visits.push(req.url);
  if(req.url!=='/')return res.end('received');
  res.setHeader('content-type','text/html');
  res.end(`<div id="spinner">Processing</div><button id="send">Save</button>
    <script>
      setTimeout(()=>document.getElementById('spinner').remove(),1500);
      document.getElementById('send').onclick=()=>fetch(document.getElementById('spinner')?'/early':'/ready');
    </script>`);
});
try{
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  const file=join(dir,'cart.yaml');
  const steps=[
    {go:'http://127.0.0.1:'+server.address().port},
    {ai:'Wait until the loading indicator with CSS selector #spinner is no longer visible.'},
    {ai:'Click the button with CSS selector #send.'}
  ];
  const browser={executablePath:process.env.MINIPERF_TEST_CHROME};
  await writeFile(file,JSON.stringify({scenarios:{cart:{steps,browser}}}));
  const compiled=await compileJourney(file,{compileProvider,signal});
  assert.equal(compiled.generated.length,2);
  assert.deepEqual(visits,[]);
  const lock=parse(await readFile(join(dir,'cart.lock.yaml'),'utf8'));
  const actions=lock.scenarios.cart.steps.map(entry=>entry.actions);
  assert.deepEqual(actions,[
    [{wait:{css:'#spinner',condition:'notvisible',timeout:'30s'}}],
    [{click:{css:'#send'}}]
  ]);
  await runJourney(file,{signal,trustTools:true,frozen:true,directory:join(dir,'results')});
  assert.deepEqual(visits,['/','/ready']);
  console.log(JSON.stringify({model,actions,visits}));
}finally{
  server.closeAllConnections();
  server.close();
  await rm(dir,{recursive:true,force:true});
}
