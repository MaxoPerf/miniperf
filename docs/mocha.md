# Repeat a Mocha suite

Run a Mocha suite several times and keep one result per test.

## Repeat a Mocha suite

Use a repeat count when the same journey needs to run several times in one Node.js process. For this example, install Mocha with `npm install --save-dev mocha@11.1.0` and save the following as `books.test.cjs`.

```javascript
const assert = require('node:assert/strict');

describe('Book cart', () => {
  // Start with an empty cart each time the suite is loaded.
  const cart = [];
  it('adds one book', () => {
    cart.push('Forest');
    assert.deepEqual(cart, ['Forest']);
  });
  it.skip('redeems a future promotion');
});
```

Save the workload as `books.yaml` in the same folder.

```yaml
modules:
  mocha:
    command: ./node_modules/.bin/mocha # Use this project's Mocha.
execution:
  - executor: mocha
    scenario: cart
    iterations: 3 # Each pass runs the complete file.
scenarios:
  cart:
    script: books.test.cjs # Use an explicit file for CommonJS or ESM.
```

Run `miniperf books.yaml`. Each pass produces one passing case and one skipped case. Expect three measured transactions. Add `holdFor: 30s` beside `iterations` to stop after the first limit is reached. The runner checks time between complete passes. A failed assertion becomes a failed sample. Add a pass/fail criterion if it should also fail CI.

Use a file or a directory of direct `.js` children. MiniPerf clears newly loaded CommonJS modules between passes. It reloads ESM entry files, but Node caches their imported dependencies. Scheduled execution rejects implicit Mocha configuration, extra CLI options and parallel workers. For independent cases that need live scaling, use `caseIsolation: true` with a single file instead.
