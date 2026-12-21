// Loopback fixture for one bench-corpus case. Binds an ephemeral port; call close() when done.
import {createServer} from "node:http";
import {once} from "node:events";
export async function start(){
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.method+" "+req.url);handle(req,res);});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  return {base:"http://127.0.0.1:"+server.address().port,hits,close:()=>new Promise(r=>{server.closeAllConnections();server.close(()=>r());})};
}
const json=(res,status,body)=>res.writeHead(status,{"content-type":"application/json"}).end(JSON.stringify(body));
function handle(req,res){req.url==="/orders/17"?json(res,200,{id:17,state:"paid"}):json(res,404,{});}
export const script=base=>({"Fetch order 17":[{request:{method:"GET",url:base+"/orders/17"}}]});
