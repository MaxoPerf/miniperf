// The hosted API and existing project files use these exact identifiers.
export const providerWorkloadType: string = 'taurus';
export const nativeModulePrefix: string = 'bzt.';

const displayedIdentifiers = new RegExp(
  [providerWorkloadType, nativeModulePrefix].map(value => value.replaceAll('.', '\\.')).join('|'),
  'gi',
);

/** Render a human-facing label or diagnostic without changing its source or wire value. */
export function displayNames(text: string): string {
  return text.replace(displayedIdentifiers, '[external]');
}
