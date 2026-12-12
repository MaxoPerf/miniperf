import {createServer} from 'node:http';

createServer((req,res)=>{
  console.log(req.method, req.url);
  if(req.method==='GET' && req.url==='/user.json'){
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify({name:'Sam'}));
  }
  if(req.method==='GET' && req.url==='/profile.html'){
    res.writeHead(200,{'content-type':'text/html'});
    return res.end('<details><summary>Show name</summary><p>Sam</p></details>');
  }
  res.writeHead(404);
  res.end();
}).listen(8080,'127.0.0.1',()=>console.log('Listening on http://127.0.0.1:8080'));
