// A loopback-only target and Graphite render fixture for the monitoring lesson.
import {createServer} from 'node:http';
let first,active=0;
const delay=()=>first && Date.now()-first>=3500 && Date.now()-first<8500?450:80;
createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1:8789');
  if(url.pathname==='/books'){
    first??=Date.now();
    const ms=delay();
    active++;
    setTimeout(()=>{active--;res.end('Books');},ms);
    return;
  }
  if(url.pathname!=='/render')return res.writeHead(404).end();
  const values={'books.delay_ms':delay(),'books.active':active};
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify(url.searchParams.getAll('target').map(target=>({
    target,datapoints:[[values[target]??null,Math.floor(Date.now()/1000)]]
  }))));
}).listen(8789,'127.0.0.1',()=>console.log('Monitoring fixture ready on 127.0.0.1:8789'));
