import {createServer} from 'node:http';
import {launchBrowser} from '../dist/journey/browser.js';

export const executablePath=process.env.MINIPERF_TEST_CHROME;
export const native={skip:!executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000};

export async function serve(t,handler) {
  const hits=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    hits.push(req.method+' '+req.url);
    handler(req,res);
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  t.after(()=>{server.closeAllConnections();server.close();});
  return {origin:'http://127.0.0.1:'+server.address().port,hits};
}

export async function open(t,run) {
  const controller=new AbortController();
  const session=await launchBrowser('chrome',{executablePath},controller.signal,undefined,undefined,false,undefined,run);
  t.after(()=>session.close());
  return session;
}

export const entry=(method,url,body,status=200)=>({method,url,status,headers:{'content-type':'text/html'},body:Buffer.from(body).toString('base64')});
