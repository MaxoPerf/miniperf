// tier: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partitionUsers } from '../dist/journey/worker-groups.js';

const one = { count: 1, weight: 1 };

test('allocates each weighted group before evenly splitting its workers in order', () => {
  const groups = Object.freeze([Object.freeze({ count: 2, weight: 2 }), Object.freeze(one)]);
  assert.deepEqual(partitionUsers(11, groups), [4, 3, 4]);
  assert.deepEqual(partitionUsers(7, [one, one, one]), [3, 2, 2]);
  assert.deepEqual(partitionUsers(1000, [{ count: 30, weight: 1 }]), [
    ...Array(10).fill(34),
    ...Array(20).fill(33),
  ]);
});

test('breaks equal decimal remainders by input order even at extreme magnitudes', () => {
  for (const [first, second] of [
    [0.2, 0.6],
    [2e-7, 6e-7],
    [5e-324, 1.5e-323],
    [333333, 999999],
  ]) {
    assert.deepEqual(
      partitionUsers(6, [
        { count: 1, weight: first },
        { count: 1, weight: second },
      ]),
      [2, 4],
    );
  }
  assert.deepEqual(partitionUsers(10_000, [{ count: 1, weight: 1_000_000 }]), [10_000]);
  assert.deepEqual(
    partitionUsers(10_000, Array(100).fill({ count: 100, weight: 1 })),
    Array(10_000).fill(1),
  );
  assert.deepEqual(partitionUsers(1, [one]), [1]);
});

test('rejects any group that cannot give each worker at least one user', () => {
  assert.throws(() => partitionUsers(2, [one, one, one]), RangeError);
  assert.throws(() => partitionUsers(6, [{ count: 4, weight: 1 }, one]), RangeError);
  assert.throws(
    () =>
      partitionUsers(10_000, [
        { count: 1, weight: Number.MIN_VALUE },
        { count: 1, weight: 1e6 },
      ]),
    RangeError,
  );
});

test('rejects invalid counts, weights and malformed groups without including their contents', () => {
  for (const n of [0, -1, 1.1, 10_001, Infinity, NaN, null, '1']) {
    assert.throws(() => partitionUsers(n, [one]), RangeError);
    assert.throws(() => partitionUsers(10_000, [{ count: n, weight: 1 }]), RangeError);
  }
  for (const weight of [0, -1, 1_000_001, Infinity, NaN, null, '1'])
    assert.throws(() => partitionUsers(1, [{ count: 1, weight }]), RangeError);
  for (const groups of [
    null,
    one,
    [],
    Array(1),
    Array(101).fill(one),
    [null],
    [{}],
    [{ count: 1 }],
    [{ weight: 1 }],
    [{ ...one, region: 'PRIVATE' }],
    [{ ...one, [Symbol()]: true }],
    [Object.create(one)],
    [
      {
        count: 1,
        get weight() {
          throw Error('PRIVATE');
        },
      },
    ],
  ]) {
    assert.throws(
      () => partitionUsers(500, groups),
      (err) => err instanceof RangeError && !err.message.includes('PRIVATE'),
    );
  }
});
