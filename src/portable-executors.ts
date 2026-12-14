/** Data-only projects regenerate executable code on the worker. k6 ships its script. */
export function hasPortableSteps(executor: unknown): executor is 'jmeter' | 'locust' {
  return executor === 'jmeter' || executor === 'locust';
}

export function canPackageApi(executor: unknown): executor is 'k6' | 'jmeter' | 'locust' {
  return executor === 'k6' || hasPortableSteps(executor);
}
