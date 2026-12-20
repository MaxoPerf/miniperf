import {managedJourneys, type ManagedScope, type ManagedRegistration,
  type ManagedApproval, type ManagedCancelApproval, type ManagedCancelMode} from '@maxoperf/miniperf';
import {readFile, writeFile} from 'node:fs/promises';

// Configure the destination independently of the untrusted review document.
// For a journey using ${tunnel.cart}, include a reviewed tunnel in input.
// tunnelRefs: {cart: {id: 'tun-0123456789', origin: 'https://cart.example'}}
// To allow AI assertions on that origin, also supply an explicit policy.
// runtime: {origins: ['https://cart.example'], modes: ['assert'], maxDecisions: 2, shareEvidence: true}
// Additional tunnels never expand runtime.origins. Omit secretRefs when using runtime AI.
export async function register(scope:ManagedScope, input:ManagedRegistration, path:string) {
  const review = await managedJourneys(scope).register(input);
  await writeFile(path, JSON.stringify(review, null, review.test.controls ? 0 : 2)+'\n', {flag:'wx', mode:0o600});
  return review.test.testId;
}

export async function preview(scope:ManagedScope, path:string, key:string) {
  const review:unknown = JSON.parse(await readFile(path, 'utf8'));
  const {destination, test, confirm} = managedJourneys(scope).preview(review, key);
  const {revision, testId, users, placement, browsers, estimatedVuHours} = test;
  const {decisionGrant, controls, syncStartRequired} = test;
  return {destination, ...(controls && {decisionGrant, controls, syncStartRequired}),
    publicEnv:test.publicEnv, secretRefs:test.secretRefs, tunnelRefs:test.tunnelRefs, runtime:test.runtime, revision, testId, users, placement, browsers, estimatedVuHours, key, confirm};
}

// Invoke only in the approved job. Pass the original reviewed digest and key.
export async function launch(scope:ManagedScope, path:string, approval:ManagedApproval) {
  const review:unknown = JSON.parse(await readFile(path, 'utf8'));
  return managedJourneys(scope).launch(review, approval);
}

// Read-only recovery after a lost response. Keep the original launch key.
export async function status(scope:ManagedScope, path:string, key:string) {
  const review:unknown = JSON.parse(await readFile(path, 'utf8'));
  return managedJourneys(scope).status(review, key);
}

// Review the run ID and stop mode before handing the digest to an approved job.
export async function previewCancel(scope:ManagedScope, path:string, key:string, mode:ManagedCancelMode='graceful') {
  const review:unknown = JSON.parse(await readFile(path, 'utf8'));
  return managedJourneys(scope).previewCancel(review, key, mode);
}

export async function cancel(scope:ManagedScope, path:string, approval:ManagedCancelApproval) {
  const review:unknown = JSON.parse(await readFile(path, 'utf8'));
  return managedJourneys(scope).cancel(review, approval);
}
