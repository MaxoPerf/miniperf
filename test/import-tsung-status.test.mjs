// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { importTsung } from '../dist/executors/import-tsung.js';

const head = '#date;pid;id;http method;host;URL;HTTP status;size;duration;transaction;match;error;tag\n';
const line = (status, extra = ';') =>
  `1796951198.292277;<0.175.0>;1;get;127.0.0.1;/odd;${status};141;0.775;-;${extra};\n`;
const read = (text) => [...importTsung(Buffer.from(head + text), 'store')];

// feature: executors/tsung
test('Tsung statuses outside 100 to 599 are failed requests without a response code', () => {
  for (const status of ['999', '099', '600']) {
    const [row] = read(line(status));
    assert.equal(row.kind, 'observation');
    assert.equal(row.outcome, 'failed_error_code');
    assert.deepEqual(row.error, { code: status, message: `Unexpected response status ${status}` });
    assert.equal('responseCode' in row, false);
  }
});

// feature: executors/tsung
test('Tsung error_no_http_status is a failed request, not a lost run', () => {
  const [row] = read(line('error_no_http_status'));
  assert.equal(row.outcome, 'failed_error_code');
  assert.deepEqual(row.error, { code: '', message: 'The server closed the connection without a response' });
  assert.equal('responseCode' in row, false);
  assert.equal(row.sampleKind, 'transaction');
});

// feature: executors/tsung
test('Tsung rows with match or error text stay unclassified before any status judgement', () => {
  assert.equal(read(line('999', 'x;'))[0].kind, 'replay-unclassified');
  assert.equal(read(line('error_no_http_status', ';x'))[0].kind, 'replay-unclassified');
});

// feature: executors/tsung
test('a status that is not three digits still throws', () => {
  for (const status of ['12', 'abc', '1234', ''])
    assert.throws(() => read(line(status)), /Invalid Tsung protocol values/);
});
