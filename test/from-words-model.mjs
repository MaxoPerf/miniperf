// A model on this machine that gives recorded answers, for the tests of words.
import {createServer} from 'node:http';

export async function model(t,answer){
  const asked=[];
  const server=createServer(async(request,response)=>{
    let body='';for await(const part of request)body+=part;
    if(request.url!=='/v1/chat/completions'){response.writeHead(200);response.end('ok');return;}
    const [system,user]=JSON.parse(body).messages.map(message=>message.content);
    asked.push({system,user});
    const content=JSON.stringify(await answer(JSON.parse(user),system));
    response.writeHead(200,{'content-type':'application/json'});
    response.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  return {origin:'http://127.0.0.1:'+server.address().port,asked};
}
