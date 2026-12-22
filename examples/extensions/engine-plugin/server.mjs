// A shop on loopback that accepts only signed orders and logs each one.
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';

let orders = 0;
createServer((request, response) => {
  const chunks = [];
  request.on('data', chunk => chunks.push(chunk)).on('end', () => {
    const body = Buffer.concat(chunks);
    const signed = request.headers['x-shop-signature'] === createHmac('sha256', 'demo-key').update(body).digest('hex');
    response.writeHead(signed ? 201 : 401, { 'content-type': 'application/json' });
    response.end(signed ? JSON.stringify({ id: `order-${++orders}`, stock: 1 }) : '{}');
    console.log(`${request.method} ${request.url} ${response.statusCode} ${body}`);
  });
}).listen(4173, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:4173'));
