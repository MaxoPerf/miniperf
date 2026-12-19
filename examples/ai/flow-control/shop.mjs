import { createServer } from 'node:http';

// Synthetic loopback target; each instance has independent state.
export async function startShop() {
  const effects = [];
  let checks = 0;
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/orders/17') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><title>Synthetic order</title>
        <h1>Order 17</h1><p id="status">pending</p>
        <button id="receipt">Receipt</button><button id="notify">Notify</button>
        <button id="return">Return</button><button id="next">Refresh status</button>
        <script>
          for (const id of ['receipt','notify','return']) document.getElementById(id).onclick = () => fetch('/orders/17/' + id, {method:'POST'});
          const refresh = async () => { const r = await fetch('/orders/17/status'); document.getElementById('status').textContent = (await r.json()).status; };
          document.getElementById('next').onclick = refresh;
          setInterval(refresh, 500);
        </script></html>`);
    } else if (req.method === 'GET' && req.url === '/orders/17/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: ++checks <= 2 ? 'pending' : 'confirmed' }));
    } else if (req.method === 'POST' && ['/orders/17/receipt', '/orders/17/notify', '/orders/17/return'].includes(req.url)) {
      effects.push(req.url.split('/').at(-1));
      res.writeHead(204).end();
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, effects,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
