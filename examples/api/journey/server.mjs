import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';

export function libraryRequest(req,res){
  if(req.url==='/forest.svg'){
    res.writeHead(200,{'content-type':'image/svg+xml'}).end(readFileSync(new URL('./forest.svg',import.meta.url)));
    return;
  }
  if(req.url==='/forest'){
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end(`
      <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Pacific Trails · Library</title>
      <style>
        body{background:#f6f7ee;color:#153e32;font:17px/1.5 system-ui;margin:0}
        main{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:40px;padding:7vh 20px}
        img{width:min(72vw,260px);box-shadow:0 12px 25px #1235;border-radius:4px}
        h1{font:700 40px Georgia,serif;margin:12px 0}
        button{display:block;color:white;background:#154c39;border:none;border-radius:7px;padding:14px 26px;font:inherit;cursor:pointer;margin-top:24px}
      </style>
      <main><img src="/forest.svg" alt="Pacific Trails book cover">
        <section>Field guide / Vol. 1<h1>Pacific Trails</h1>
          <output id="status">Available</output>
          <button id="reserve" onclick="document.querySelector('#status').textContent='Reserved'">Reserve book</button>
        </section></main>`);
    return;
  }
  if(req.url==='/covers'||req.url==='/covers-reversed'){
    const colors=req.url==='/covers'?['blue','red']:['red','blue'];
    res.writeHead(200,{'content-type':'text/html'}).end('<body style="margin:0">'+colors.map(color=>
      `<button aria-label="Sample" style="width:224px;height:224px;background:${color}" onclick="location.href='${color==='red'?'/record':'/choose'}'"></button>`
    ).join(''));
    return;
  }
  if(req.url==='/frames') {
    res.writeHead(200,{'content-type':'text/html'}).end(`
      <iframe id="library" title="Library" src="/record-reader"></iframe>
      <button id="finish" onclick="this.textContent='Done'">Finish</button>`);
    return;
  }
  if(req.url==='/choose') {
    res.writeHead(200,{'content-type':'text/html'}).end(`
      <button id="paperback" onclick="document.querySelector('output').textContent='Paperback'">Reserve</button>
      <button id="hardcover" onclick="document.querySelector('output').textContent='Hardcover'">Reserve</button>
      <output>Available</output>`);
    return;
  }
  if(req.url==='/api/orders/A1') {
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      order:'A1',summary:'Order A1: two field guides for 24.00 USD, arriving on Friday.'
    }));
    return;
  }
  const reader=req.url==='/record-reader';
  if(!reader && req.url!=='/record' && !req.headers['x-reader']) {res.writeHead(401).end();return;}
  if(req.url==='/api/catalog') {
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      'book.list':[{'catalog number':17,'in stock':true}]
    }));
  } else if(req.url==='/api/books') {
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({books:[{id:17}]}));
  } else if(reader||req.url==='/books/17'||req.url==='/record') {
    res.writeHead(200,{'content-type':'text/html'}).end(`
      <title>Library</title>
      ${reader?'<label>Reader <input id="reader"></label>':''}
      <button id="reserve" onclick="document.querySelector('#status').textContent='Reserved'">Reserve book</button>
      <output id="status">Available</output>`);
  } else res.writeHead(404).end();
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  createServer(libraryRequest).listen(41417,'127.0.0.1',()=>console.log('Library ready at http://127.0.0.1:41417'));
