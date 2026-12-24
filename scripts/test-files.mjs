/** Which repository paths are test files. Kept apart so a test can read it without processes or network. */
export const isTest = file => /^(?:test\/(?:[^/]+\.test\.mjs|qualify-[^/]+\.mjs)|packages\/sdk\/test\/[^/]+\.test\.mjs|examples\/[^/]+\/[^/]+\/verify\.test\.mjs)$/.test(file);
