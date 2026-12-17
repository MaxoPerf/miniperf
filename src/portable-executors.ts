/** Data-only projects regenerate executable code on the worker. k6 ships its script. */
export function hasPortableSteps(executor: unknown): executor is 'jmeter' | 'locust' | 'gatling' {
  return executor === 'jmeter' || executor === 'locust' || executor === 'gatling';
}

/** The one registry of native API engines. Exporters, launchers, flags and tool schemas derive from it. */
export const nativeApiExecutors = ['k6', 'jmeter', 'locust', 'gatling'] as const;
export type NativeApiExecutor = typeof nativeApiExecutors[number];
/** "k6, jmeter, locust or gatling" */
export const nativeApiExecutorList = nativeApiExecutors.slice(0, -1).join(', ') + ' or ' + nativeApiExecutors[nativeApiExecutors.length - 1];
export function canPackageApi(executor: unknown): executor is NativeApiExecutor {
  return nativeApiExecutors.some((name) => name === executor);
}
