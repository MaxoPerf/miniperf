import {createServer} from 'node:http';

createServer((req,res)=>{
  if(req.url==='/choose') {
    res.writeHead(200,{'content-type':'text/html'}).end(`
      <button id="paperback" onclick="document.querySelector('output').textContent='Paperback'">Reserve</button>
      <button id="hardcover" onclick="document.querySelector('output').textContent='Hardcover'">Reserve</button>
      <output>Available</output>`);
    return;
  }
  if(req.url!=='/record' && !req.headers['x-reader']) {res.writeHead(401).end();return;}
  if(req.url==='/api/books') {
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({books:[{id:17}]}));
  } else if(req.url==='/books/17'||req.url==='/record') {
    res.writeHead(200,{'content-type':'text/html'}).end(`
      <title>Library</title>
      <button id="reserve" onclick="document.querySelector('#status').textContent='Reserved'">Reserve book</button>
      <output id="status">Available</output>`);
  } else res.writeHead(404).end();
}).listen(41417,'127.0.0.1',()=>console.log('Library ready at http://127.0.0.1:41417'));
