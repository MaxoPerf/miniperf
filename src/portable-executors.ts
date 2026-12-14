/** Data-only projects regenerate executable code on the worker. k6 ships its script. */
export function hasPortableSteps(executor: unknown): executor is 'jmeter' | 'locust' | 'gatling' {
  return executor === 'jmeter' || executor === 'locust' || executor === 'gatling';
}

export function canPackageApi(executor: unknown): executor is 'k6' | 'jmeter' | 'locust' | 'gatling' {
  return executor === 'k6' || hasPortableSteps(executor);
}
