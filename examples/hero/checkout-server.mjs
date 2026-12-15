// A loopback MaxoMart checkout that degrades as more orders arrive at once.
// It counts requests in flight. Up to 9 it confirms every order. From 10 it slows down and every 30th order gets 503.
// From 16 every 20th order also returns 200 with a declined payment. From 21 every 8th order returns 500.
// A failed step stops that user, so the user count flattens as errors grow. In checkout-ramp.yaml
// that keeps about 10 requests in flight, so only the 503 rule is reached.
// The rule is a counter, not a random number, so every run degrades at the same user counts.
import {createServer} from 'node:http';

let inFlight = 0, count = 0;
createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:8794');
  if (url.pathname !== '/checkout') return res.writeHead(404).end();
  const n = ++inFlight, k = ++count;
  const [status, body, wait] =
    n >= 21 && k % 8 === 0 ? [500, 'Internal error', 400] :
    n >= 16 && k % 20 === 0 ? [200, 'Payment declined', 300] :
    n >= 10 && k % 30 === 0 ? [503, 'Payment service busy', 200] :
    [200, 'Order Confirmed! Total $73.42', 80 + 20 * n];
  setTimeout(() => {
    inFlight--;
    res.writeHead(status, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'})
      .end(`<!doctype html><title>MaxoMart</title><h1>${body}</h1>`);
  }, wait);
}).listen(8794, '127.0.0.1', () => console.log('MaxoMart checkout ready at http://127.0.0.1:8794/checkout'));
