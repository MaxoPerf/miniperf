import { once } from 'node:events';
import { createServer } from 'node:http';

export function journey(address) {
  return {
    journey: {
      'default-address': address + '/root',
      'store-cache': false,
      headers: {'X-Client':'shop'},
      requests: [
        {'include-scenario':'optional'},
        {url:'ticket', label:'ticket', 'extract-jsonpath': {
          ticket: {jsonpath:'order.id', default:'missing'},
          region: {jsonpath:'shipping.zone', default:'domestic'},
        }},
        {'include-scenario':'checkout'},
        {url:'receipt/${ticket}', label:'receipt', method:'POST', headers:{'X-Region':'${region}'},
          body:'${pin} ${sku} ${item}'},
      ],
    },
    optional: {requests:[]},
    checkout: {
      'default-address': address + '/shop',
      requests: [
        {url:'pin/${ticket}', label:'pin', 'extract-regexp': {
          pin: {regexp:'pin=(.+?)!', 'match-no':2, template:'$1$', default:'missing'},
        }},
        {'include-scenario':'inventory'},
      ],
    },
    inventory: {
      requests: [
        {url:'xml/${pin}', label:'xml', 'extract-xpath': {sku: {xpath:'/stock/sku/text()', default:'missing'}}},
        {url:'html/${sku}', label:'html', 'extract-css-jquery': {item: {expression:'.item', default:'missing'}}},
      ],
    },
  };
}

export async function witness() {
  const seen = [];
  let n = 0;
  const server = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push([req.method,req.url,req.headers['x-client'],req.headers['x-region'] ?? '',Buffer.concat(chunks).toString()]);
    if (req.url === '/root/ticket') {
      n++;
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({order:{id:'ticket' + n}}));
    } else if (req.url.startsWith('/shop/pin/')) {
      res.end('pin=first' + n + '! pin=second!');
    } else if (req.url.startsWith('/shop/xml/')) {
      res.setHeader('content-type','application/xml');
      res.end('<stock><sku>sku' + n + '</sku></stock>');
    } else if (req.url.startsWith('/shop/html/')) {
      res.setHeader('content-type','text/html');
      res.end('<p class="item">pencil' + n + '</p>');
    } else if (req.url === '/page') {
      res.setHeader('content-type','text/html');
      res.end('<html><body><img src="/pencil.png"></body></html>');
    } else if (req.url.startsWith('/checkout/')) {
      res.writeHead(201,{'content-type':'text/plain'});
      res.end('receipt 123');
    } else res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {seen, address:'http://127.0.0.1:' + server.address().port,
    close:() => new Promise(resolve => server.close(resolve))};
}

export const expected = [1,2].flatMap(n => [
  ['GET','/root/ticket','shop','',''],
  ['GET','/shop/pin/ticket' + n,'shop','',''],
  ['GET','/shop/xml/first' + n,'shop','',''],
  ['GET','/shop/html/sku' + n,'shop','',''],
  ['POST','/root/receipt/ticket' + n,'shop','domestic',`first${n} sku${n} pencil${n}`],
]);
