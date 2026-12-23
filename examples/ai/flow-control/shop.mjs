import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

// Synthetic loopback target; each instance has independent state.
export async function startShop(port = 0) {
  const effects = [];
  const routes = new Map();
  const events = [];
  let checks = 0;
  let providerCalls = 0;
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      providerCalls++;
      return evaluate(req, res);
    }
    const route = routes.get(req.url);
    if (route && req.method === 'GET') {
      events.push(route.name);
      if (route.kind === 'effect') {
        res.writeHead(200, {'content-type':'text/html'}).end('<h1>Action recorded</h1>');
      } else if (route.kind === 'http') {
        res.writeHead(202, {'content-type':'application/json'}).end(JSON.stringify({status:route.state}));
      } else {
        res.writeHead(202, {'content-type':'text/html'}).end(
          `<!doctype html><html lang="en"><link rel="icon" href="data:,"><title>Order</title><h1>Order status: ${route.state}</h1>
<a id="ship" href="/scenario/effect/ship">Ship</a><a id="hold" href="/scenario/effect/hold">Hold</a></html>`);
      }
      return;
    }
    if (req.method === 'GET' && req.url === '/orders/17') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><title>Synthetic order</title>
        <h1>Order 17</h1><p id="status">pending</p>
        <button id="receipt">Receipt</button><button id="notify">Notify</button>
        <button id="return">Return</button><button id="next">Refresh status</button>
        <script>
          for (const id of ['receipt','notify','return']) document.getElementById(id).onclick = () => fetch('/orders/17/' + id, {method:'POST'});
          const refresh = async () => { const r = await fetch('/orders/17/status'); const {status} = await r.json(), shown = document.getElementById('status'); if (shown.textContent !== status) shown.textContent = status; };
          document.getElementById('next').onclick = refresh;
          setInterval(refresh, 500);
        </script></html>`);
    } else if (req.method === 'GET' && req.url === '/orders/17/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: ++checks <= 2 ? 'pending' : 'confirmed' }));
    } else if (req.method === 'POST' && ['/orders/17/receipt', '/orders/17/notify', '/orders/17/return'].includes(req.url)) {
      effects.push(req.url.split('/').at(-1));
      if (port) console.log(req.method, req.url);
      res.writeHead(204).end();
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  function bind(kind, name, state) {
    if (state !== undefined && !['pending','confirmed','cancelled'].includes(state)) throw Error('Unknown order status');
    const path = '/scenario/' + kind + '/' + encodeURIComponent(name);
    routes.set(path,{kind,name,state});
    return origin + path;
  }
  for (const action of ['ship','hold']) bind('effect',action);
  return {origin, effects, events, get checks() { return checks; }, get providerCalls() { return providerCalls; },
    http: (state, {name}) => bind('http',name,state),
    page: (state, {name}) => bind('page',name,state),
    effect: name => bind('effect',name),
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

// Evaluate only these authored questions against the actual response or page heading.
function answer(instruction, status) {
  switch (instruction) {
    case 'Is the order confirmed?':
    case 'Is the current order status confirmed? Pending or cancelled means no.':
      return status === 'confirmed';
    case 'Is the order pending?':
      return status === 'pending';
    case 'Classify the order':
    case 'What is the order status?':
    case 'What is the current order status?':
      return status;
    default:
      throw Error('Unknown question');
  }
}

async function evaluate(req, res) {
  try {
    let body = '';
    for await (const part of req) {
      body += part;
      if (body.length > 3 * 1024 * 1024) return res.writeHead(413).end();
    }
    const {model, messages} = JSON.parse(body);
    const content = messages.at(-1).content;
    const text = Array.isArray(content) ? content.find(part => part.type === 'text')?.text : content;
    const {instruction, evidence} = JSON.parse(text);
    const heading = evidence.elements?.find(element => element.role === 'heading')?.name;
    const status = evidence.response ? JSON.parse(evidence.response.body).status :
      /^Order status: (pending|confirmed|cancelled)$/.exec(heading)?.[1];
    if (model !== 'fixture' || evidence.mode !== 'decide' || !['confirmed','pending','cancelled'].includes(status)) {
      return res.writeHead(400).end();
    }
    const decision = {schemaVersion:3,kind:'decision',
      observationId:evidence.observationId,value:answer(instruction,status)};
    const message = {role: 'assistant', content: JSON.stringify({decision})};
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
      choices: [{message, finish_reason: 'stop'}]
    }));
  } catch {
    res.writeHead(400).end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const shop = await startShop(41421);
  console.log('Synthetic shop and local evaluator at', shop.origin);
}
