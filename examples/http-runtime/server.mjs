// A loopback order desk for shop.yaml. Nothing is stored.
import {createServer} from 'node:http';

const port=Number(process.env.PORT??8787);
createServer((req,res)=>{
  const origin='http://127.0.0.1:'+port;
  const body=req.url==='/orders'?{newest:origin+'/orders/17'}:
    req.url==='/orders/17'?{id:'order-17',state:'paid'}:undefined;
  console.log(req.method,req.url);
  res.writeHead(req.method==='GET'&&body?200:404,{'content-type':'application/json'}).end(JSON.stringify(body??{}));
}).listen(port,'127.0.0.1');
