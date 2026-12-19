import http from 'k6/http';
import { check } from 'k6';

// The lab uses a single column of unquoted book IDs.
const items = open('./items.csv').trim().split(/\r?\n/);
if (items.shift() !== 'item' || !items.length || items.some(id => !/^[\w-]+$/.test(id))) {
  throw new Error('Expected an item header followed by one plain book ID per line');
}

export const options = { thresholds: { checks: ['rate==1'] } };

export default function () {
  const item = items[__ITER % items.length];
  const response = http.get('http://127.0.0.1:8787/?item=' + encodeURIComponent(item), {
    tags: { name: 'Find book' },
  });
  check(response, {
    'found the requested book': r => r.status === 200 && r.body.includes('<p id="item">' + item + '</p>'),
  });
}
