// A shop on loopback that accepts only signed requests and logs each one. PORT and STOCK are optional.
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';

let orders = 0;
createServer((request, response) => {
  const chunks = [];
  request.on('data', chunk => chunks.push(chunk)).on('end', () => {
    const body = Buffer.concat(chunks);
    const signed = request.headers['x-shop-signature'] === createHmac('sha256', 'demo-key').update(body).digest('hex');
    response.writeHead(signed ? 201 : 401, { 'content-type': 'application/json' });
    const order = signed && request.url === '/orders';
    response.end(order ? JSON.stringify({ id: `order-${++orders}`, stock: Number(process.env.STOCK ?? 1) }) : '{}');
    console.log(`${request.method} ${request.url} ${response.statusCode} ${request.headers['x-shop-transport']} ${body}`);
  });
}).listen(Number(process.env.PORT ?? 4173), '127.0.0.1', function () {
  console.log(`Listening on http://127.0.0.1:${this.address().port}`);
});
