import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

const executablePath=process.env.MINIPERF_TEST_CHROME;
export const opts={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:90000};
const page='<body><button onclick="document.body.insertAdjacentHTML(\'beforeend\',\'<p id=confirmation>Order placed</p>\')">Buy</button></body>';

export const pinnedStep=(extra,inside)=>({ai:{instruction:'Click checkout',action:'act',compiled:[{click:{locators:[{by:'css',value:'#gone'}]}}],...(inside&&extra)},...(!inside&&extra)});
export async function run(t,{scenario={},top={},provider='buy',flags={}}){
  const root=await mkdtemp(join(process.cwd(),'.heal-ai-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_,res)=>res.writeHead(200,{'content-type':'text/html'}).end(page));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(root,'shop.yaml');
  const steps=scenario.steps??[pinnedStep(),{assert:{css:'#confirmation',text:'Order placed'}}];
  await writeFile(file,stringify({...top,browser:{executablePath,timeout:'4s'},scenarios:{shop:{...scenario,steps:[{go:'http://127.0.0.1:'+server.address().port},...steps]}}}));
  const calls=[];
  let n=0;
  const runtimeProvider={supportsVision:true,async decide(instruction,evidence){
    calls.push(instruction);
    const ref=evidence.elements.find(e=>e.name==='Buy')?.ref;
    return provider==='uncertain'||(provider==='narrow-uncertain'&&++n===1)||!ref?{schemaVersion:2,observationId:evidence.observationId,kind:'action',op:'uncertain'}
      :{schemaVersion:2,observationId:evidence.observationId,kind:'action',op:'click',targetRef:ref};
  }};
  const directory=join(root,'out');
  const result=await runJourney(file,{signal:t.signal,trustTools:true,directory,runtimeProvider,...flags}).then(()=>({ok:true}),error=>({ok:false,error}));
  const log=(await readdir(directory,{recursive:true}).catch(()=>[])).find(f=>f.endsWith('.ai.ldjson'));
  const rows=log?(await readFile(join(directory,log),'utf8')).trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];
  return {...result,calls,rows,directory};
}

