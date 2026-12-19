import {createServer} from 'node:http';

const server=createServer((req,res)=>{
  console.log(req.method, req.url);
  if(req.method==='GET' && req.url==='/user.json'){
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify({name:'Sam'}));
  }
  if(req.method==='GET' && req.url==='/profile.js'){
    res.writeHead(200,{'content-type':'text/javascript'});
    return res.end(`document.querySelector('button').onclick=async()=>{
      const profile=await (await fetch('/user.json')).json();
      document.querySelector('p').textContent=profile.name;
      document.querySelector('button').disabled=true;
    };`);
  }
  if(req.method==='GET' && req.url==='/interactive.html'){
    res.writeHead(200,{'content-type':'text/html'});
    return res.end('<button>Load profile</button><p>Waiting</p><script src="/profile.js"></script>');
  }
  if(req.method==='GET' && req.url==='/profile.html'){
    res.writeHead(200,{'content-type':'text/html'});
    return res.end('<details><summary>Show name</summary><p>Sam</p></details>');
  }
  if(req.method==='GET' && req.url==='/app'){
    res.writeHead(200,{'content-type':'text/html'});
    return res.end('<input name="name"><button onclick="document.querySelector(\'p\').textContent=document.querySelector(\'input\').value===\'sample-input\'?\'fixture-result\':\'bad\'">Send</button><p>waiting</p>');
  }
  res.writeHead(404);
  res.end();
});
server.listen(Number(process.argv[2]??8080),'127.0.0.1',()=>{
  console.log('Listening on http://127.0.0.1:'+server.address().port);
});
