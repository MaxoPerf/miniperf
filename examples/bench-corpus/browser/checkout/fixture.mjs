// Loopback fixture for one bench-corpus case. Binds an ephemeral port; call close() when done.
import {createServer} from "node:http";
import {once} from "node:events";
export async function start(){
  const hits=[];let n=0;
  const server=createServer((req,res)=>{hits.push(req.method+" "+req.url);n++;handle(req,res,n,hits);});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  return {base:"http://127.0.0.1:"+server.address().port,hits,close:()=>new Promise(r=>{server.closeAllConnections();server.close(()=>r());})};
}
const page=(res,body)=>res.writeHead(200,{'content-type':'text/html'}).end('<!doctype html><title>'+(body.title??'Page')+'</title>'+body.html);
function handle(req,res){
  if(req.url==="/payment")return page(res,{title:"Pay",html:"<h1 id=title>Payment</h1>"});
  page(res,{title:"Cart",html:"<h1>Cart</h1><a href=/payment><button>Continue</button></a>"});
}
export const script=base=>({
  "click the Continue button":[{click:{role:"button",name:"Continue"}}],
  "check the page says Payment":[{assertText:{locators:[{by:"id",value:"title"}],expected:"Payment"}}],
});
