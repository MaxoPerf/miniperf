// A loopback order desk for shop.yaml. Every POST creates a new order ID. Nothing is stored beyond memory.
import {createServer} from 'node:http';

const port=Number(process.env.PORT??8787);
const orders=new Map();
let count=0;
createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  const send=(status,body)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(body));
  if(req.method==='POST'&&url.pathname==='/orders'){
    const id='order-'+(++count);
    orders.set(id,'paid');
    return send(201,{orders:[{id}]});
  }
  if(req.method==='GET'&&url.pathname==='/orders/lookup'){
    const ref=url.searchParams.get('ref');
    if(!ref)return send(400,{error:'missing query parameter ref (an order id)'});
    const state=orders.get(ref);
    return state?send(200,{state}):send(404,{error:'unknown order'});
  }
  send(404,{});
}).listen(port,'127.0.0.1');
