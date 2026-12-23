// A shop on your own machine: POST /login returns a token, GET /orders wants it.
import {createServer} from 'node:http';

let logins=0;
createServer((req,res)=>{
  const send=(status,body)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(body));
  if(req.url==='/login'&&req.method==='POST'){
    logins+=1;
    return send(200,{token:'demo-'+logins});
  }
  if(req.url==='/stats')return send(200,{logins});
  if(!/^Bearer demo-\d+$/.test(req.headers.authorization??''))return send(401,{error:'log in first'});
  if(req.url==='/orders')return send(200,{orders:[{id:1}]});
  if(req.url==='/me')return send(200,{name:'reader'});
  send(404,{error:'not found'});
}).listen(41427,'127.0.0.1',()=>console.log('Shop ready at http://127.0.0.1:41427'));
