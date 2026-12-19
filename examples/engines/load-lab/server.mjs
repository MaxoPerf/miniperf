import {createServer} from 'node:http';

const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:8787');
  if (url.pathname !== '/') return res.writeHead(404).end();
  const item = url.searchParams.get('item') ?? '';
  console.log(req.method, url.pathname + url.search);
  res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
  // Simulate a short lookup to keep the live examples gentle on a laptop.
  setTimeout(() => res.end(`<!doctype html><title>Books</title><h1>Books</h1><p id="item">${escape(item)}</p>`), 60);
}).listen(8787, '127.0.0.1', () => console.log('Books ready at http://127.0.0.1:8787/'));
