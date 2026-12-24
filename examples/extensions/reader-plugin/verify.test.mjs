// tier: integration
import {conformReader} from '../../../dist/reader-conformance.js';

conformReader({
  plugin: new URL('./index.js', import.meta.url), packageName: 'acme-reader-example', id: 'acme', reader: 'csv',
  good: 'fixtures/good.csv', malformed: 'fixtures/malformed.csv', empty: 'fixtures/empty.csv',
  expect: {samples: 3, labels: ['Browse', 'Confirm', 'Pay']},
});
