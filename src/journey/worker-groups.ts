export type WorkerGroup = { count: number; weight: number };

function invalid(): never {
  throw new RangeError(
    'Use 1–100 worker groups with positive integer counts and weights above 0 up to 1000000. Total users and workers must each be 1–10000.',
  );
}

function positiveCount(value: number) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 10_000;
}

/** Check assignment shape independently of any particular scenario's user budget. */
export function workerGroupCount(groups: readonly WorkerGroup[]): number {
  if (
    !Array.isArray(groups) ||
    groups.length < 1 ||
    groups.length > 100 ||
    Reflect.ownKeys(groups).length !== groups.length + 1
  )
    invalid();

  let workers = 0;
  for (let index = 0; index < groups.length; index++) {
    const group = Object.getOwnPropertyDescriptor(groups, index)?.value;
    if (
      !group ||
      typeof group !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(group)) ||
      Reflect.ownKeys(group).length !== 2 ||
      Object.keys(group).length !== 2
    )
      invalid();
    const count: number = Object.getOwnPropertyDescriptor(group, 'count')?.value;
    const weight: number = Object.getOwnPropertyDescriptor(group, 'weight')?.value;
    if (!positiveCount(count) || !Number.isFinite(weight) || weight <= 0 || weight > 1_000_000)
      invalid();
    workers += count;
    if (workers > 10_000) invalid();
  }
  return workers;
}

/** Assign users by group weight, then split each share evenly in worker order. */
export function partitionUsers(users: number, groups: readonly WorkerGroup[]): number[] {
  if (!positiveCount(users)) invalid();
  workerGroupCount(groups);
  const rows = groups.map(({ count, weight }) => {
    // Scale decimal weights to one integer denominator. Binary floating point
    // would break ties such as 0.2 versus 0.6 when sharing six users.
    const [digits, power = '0'] = weight.toString().split('e');
    const [whole, fraction = ''] = digits!.split('.');
    return { count, units: BigInt(whole! + fraction), power: Number(power) - fraction.length };
  });

  const scale = Math.min(...rows.map((row) => row.power));
  const weights = rows.map((row) => row.units * 10n ** BigInt(row.power - scale));
  const total = weights.reduce((sum, weight) => sum + weight, 0n);
  let remaining = users;
  const shares = weights.map((weight, index) => {
    const numerator = BigInt(users) * weight;
    const share = Number(numerator / total);
    remaining -= share;
    return { index, share, remainder: numerator % total };
  });
  const ranked = [...shares].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const row of ranked.slice(0, remaining)) row.share++;

  return shares.flatMap(({ index, share }) => {
    const { count } = rows[index]!;
    if (share < count)
      throw new RangeError(
        'Each worker group needs at least one user per worker. Adjust weights or worker counts.',
      );
    const base = Math.floor(share / count);
    return Array.from({ length: count }, (_, i) => base + Number(i < share % count));
  });
}
