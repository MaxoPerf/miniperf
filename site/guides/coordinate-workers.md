# Share data across workers
<!-- navigation {"group":"load"} -->

Pass an order between two users. Check the handoff locally before configuring mutually authenticated connections across hosts.

## Share a queue across two local workers

The [handoff journey](../../examples/api/journey/shared-workers.yaml) needs no browser, provider or external service. User 1 pushes order 17 onto a queue. User 2 removes it and checks the ID. Both increment the same counter and wait at a barrier before checking that the counter reached two. The queue and barrier each have a five-second timeout.

From a built checkout, run both users on one worker first.

The file [`shared-workers.yaml`](../../examples/api/journey/shared-workers.yaml):

<!-- file: examples/api/journey/shared-workers.yaml -->
```yaml
# Hand an order from one virtual user to another
# User 1 pushes order 17. The other user waits up to five seconds to pop it. Both
# increment the shared finished counter before joining the delivered barrier.
version: 1
variables:
  shared:
    finished: 0
execution:
  - scenario: handoff
    concurrency: 2
    iterations: 1
scenarios:
  handoff:
    steps:
      - if: 'user.id == 1'
        then:
          - push:
              queue: orders
              value: {id: 17}
        else:
          - pop: {queue: orders, timeout: 5s}
            save: order
          - assert: 'order.id == 17'
      - increment: {name: finished}
      - barrier: {name: delivered, count: 2, timeout: 5s}
      - assert: 'shared.finished == 2'
```

```sh
miniperf run examples/api/journey/shared-workers.yaml --frozen --json
```

Expect `completed: 2` and `failed: 0`. On a Unix host, try the [Node SDK supervisor](../../examples/api/journey/shared-workers.mjs) with the same file.

```sh
node examples/api/journey/shared-workers.mjs
```

The supervisor checks the single-worker result, then starts two concurrent SDK assignments in the same Node process. Each assignment runs one partition. The two partitions coordinate over a local Unix socket. On success the script prints the completed iteration counts and removes its private temporary directory.

```json
{"localCompleted":2,"completedByWorker":[1,1]}
```

To adapt the supervisor, keep these constraints in mind.

- Create a private directory with a short path. Call `startJourneyCoordinator` once with a run ID, the ordered list of unique runner IDs and that directory. Use a fresh output directory per worker. For revocable leases, [recheck worker access](#recheck-worker-access-during-a-run).
- Start every partition concurrently with the same frozen project, scenario manifest and identical initial `variables.shared` values. Use JSON values only. Keep project tools, MCP servers and hooks out of coordinated runs.
- Assign worker `i` the runner ID at index `i`, `partition: {index: i, count: runnerIds.length}` and `shared: {path: hub.path, token: hub.tokens[i]}`. Give each worker only its own single-use token. Keep tokens out of YAML, logs and archives.
- Bound the run with an abort signal and call `await hub.close()` in `finally`. If a connection drops during a queue read or increment, the operation may already have taken effect. Check the results before starting a fresh run with a new coordinator. Never replay an uncertain operation.

A supervisor can also spawn CLI processes. Give each child its own `MAXOPERF_RUN_ID`, `MAXOPERF_RUNNER_ID` and `MAXOPERF_SCENARIO_MANIFEST` assignment, plus `MAXOPERF_SHARED_SOCKET` and `MAXOPERF_SHARED_TOKEN` from the hub. Pass `--frozen --worker-partition I/N` and a separate output directory. All workers use the same run ID. The supervisor must remain alive until they finish.

The coordinator waits up to 30 seconds for the roster. A worker failure interrupts active peers, including blocked readers. Each step reads the latest shared values at its start. Use `await` or a barrier to order dependent operations.

When you [resize a journey](pace-users.md#resize-a-journey-from-the-sdk), a retiring user can finish its current handoff during the drain grace. With matching versions, the worker then cancels any outstanding queue or variable wait for that user. A cancelled barrier fails the current generation. Other readers keep their place. Earlier versions wait for the operation timeout, so always set a finite timeout. Verify the managed worker release separately before relying on this behavior across hosts.

## Share state across hosts with mutual TLS

Use an explicit SDK supervisor for workers on separate hosts you control. The [handoff journey](../../examples/api/journey/shared-workers.yaml) and [partition rules](#share-a-queue-across-two-local-workers) stay the same. The coordinator uses TLS 1.3 and verifies both peers. Neither coordinator enrolls workers in MaxoPerf. For managed execution, respect the [frozen plan's worker limit](plan-workers.md#check-a-packed-run-before-allocating-workers) and fleet admission checks.

Provision a server certificate for `hub.test` and a distinct client certificate and private key for each worker. Supply certificates, keys and trusted CA certificates as PEM strings. The supervisor trusts the CA that issued the worker certificates. Each worker trusts the CA that issued the server certificate. Keep private keys on their respective hosts.

### Start the coordinator

In this example, `workerCerts` holds the public client certificates in runner order. Pin each leaf certificate using the lowercase SHA-256 hex digest of its DER bytes. Hashing the PEM text gives a different value. Bind to the IP address of an approved private interface reachable from the workers. Use a DNS name from the server certificate for `serverName`, even when connecting by IP. Port zero requests an available port.

```js
import {createHash, X509Certificate} from 'node:crypto';
import {startJourneyTlsCoordinator} from '@maxoperf/miniperf';

export async function supervise({runId, cert, key, ca, workerCerts, launch, authorize}) {
  const runnerIds = ['worker-0', 'worker-1'];
  const host = '10.0.0.1';
  const clientSha256 = workerCerts.map(pem =>
    createHash('sha256').update(new X509Certificate(pem).raw).digest('hex')
  );
  const hub = await startJourneyTlsCoordinator({
    runId, runnerIds, host, port: 0, cert, key, ca, clientSha256, authorize,
  });
  try {
    const results = await Promise.allSettled(runnerIds.map(async (runnerId, index) =>
      launch({
        runId, runnerId, partition: {index, count: runnerIds.length},
        host, port: hub.port, serverName: 'hub.test', token: hub.tokens[index],
      })
    ));
    return results.map((result, index) => {
      if (result.status === 'rejected') throw Error('Check worker ' + runnerIds[index]);
      return result.value;
    });
  } finally {
    await hub.close();
  }
}
```

Supply your own `launch` function and optionally [recheck worker access](#recheck-worker-access-during-a-run) with `authorize`. Use a private, authenticated channel to deliver each assignment only to its intended worker. Have the function wait for that worker's final result with a bounded timeout. Returning at dispatch would close the coordinator too soon. Keep the token out of command arguments, output, YAML and project archives.

### Connect each worker

Each worker combines its assignment with its own client credentials and server CA. Use the same frozen revision and manifest on both hosts. The example uses the [handoff manifest](../../examples/api/journey/shared-workers.mjs) and a fresh output directory per worker.

```js
import {runJourney} from '@maxoperf/miniperf';

export async function runWorker(job, {file, manifestPath, directory, ca, cert, key}) {
  const {runId, runnerId, partition, host, port, serverName, token} = job;
  const shared = {tls: {host, port, serverName, ca, cert, key}, token};
  return runJourney(file, {
    frozen: true, directory, signal: AbortSignal.timeout(60000),
    assignment: {runId, runnerId, manifestPath, partition, shared},
  });
}
```

### Launch a CLI worker

On Unix, create a private regular file owned by the worker with mode `0600` outside the project. Use no symbolic or hard links. Write the entire `shared` object above as UTF-8 JSON with `tls` and `token` at the top level. Use `JSON.stringify(shared)` to preserve PEM line breaks. The file limit is 256 KiB.

Pass the absolute path in `MAXOPERF_SHARED_TLS_FILE`. Leave `MAXOPERF_SHARED_SOCKET` and `MAXOPERF_SHARED_TOKEN` unset. Remove the file after the worker exits. For a supervisor using run ID `demo`, the first worker could run the following command.

```sh
MAXOPERF_RUN_ID=demo MAXOPERF_RUNNER_ID=worker-0 \
MAXOPERF_SCENARIO_MANIFEST=/run/miniperf/manifest.json \
MAXOPERF_SHARED_TLS_FILE=/run/miniperf/worker-0.json \
miniperf run shared-workers.yaml --frozen --worker-partition 0/2 --output ./worker-0 --json
```

Launch `worker-1` concurrently with its own file, output directory and partition `1/2`. Expect one completed iteration and zero failures per worker. If a worker cannot join, check the selected port, server certificate name, trusted CAs, roster order and certificate digest for that slot. Never disable verification or reuse a token. After an interrupted operation, reconcile any effects before starting a new run with fresh tokens.

### Keep TLS credentials in the supervisor

On Linux a Node supervisor can launch the CLI on a private socket pair. Use this when the worker process should never receive the coordinator token or TLS private key. Give each supervisor its own `shared` credentials from the TLS example. Each child receives only its run identity, manifest path and the descriptor number. Start all partitions concurrently.

The [Node SDK launcher](../../examples/api/journey/shared-relay.mjs) accepts the absolute paths to the CLI, journey, output directory and manifest. Call it once per partition. The supervisor reads credentials through your trusted provisioning channel and passes them to `relayJourneyWorker`.

```js
import {launchPartition} from './examples/api/journey/shared-relay.mjs';

await launchPartition({
  cli, file, output, manifestPath,
  identity: {runId, runnerId, partition},
  shared: {tls: {host, port, serverName, ca, cert, key}, token},
  signal
});
```

Derive `identity` from the trusted roster. For example, the first worker has `{runId: 'demo', runnerId: 'worker-0', partition: {index: 0, count: 2}}`. Keep descriptor 3 reserved for secret bindings. Do not mix descriptor 4 with a coordinator file, socket path or token in the environment. The supervisor checks the child's identity before sending the grant over authenticated TLS. Use an abort signal tied to cancellation and lease expiry. Losing a worker breaks pending waits across the group. Discard the run after an uncertain operation.

## Recheck worker access during a run

Both [Unix](#share-a-queue-across-two-local-workers) and [mutual TLS](#share-state-across-hosts-with-mutual-tls) supervisors can pass an optional async `authorize` function to the SDK coordinator. Use it when a worker's lease can expire while the test runs. Token and certificate checks still apply. The supervisor supplies the policy. This option grants no MaxoPerf fleet admission.

For example, provide a trusted `checkLease` function that checks the current lease against the run, worker, partition index and count, and approved journey digest. Forward the abort signal to the lookup. The journey digest identifies the coordinated execution and is distinct from the TLS certificate fingerprint.

```js
import {inspectJourneyCoordinationDigest, startJourneyCoordinator} from '@maxoperf/miniperf';

export async function startWithLeases({runId, runnerIds, directory, file, manifestPath, checkLease}) {
  const approved = await inspectJourneyCoordinationDigest(file, manifestPath);
  const authorize = async ({runId, runnerId, partition, digest, phase}, signal) => {
    if (digest !== approved) return false;
    const allowed = await checkLease({runId, runnerId, partition, digest, phase}, signal);
    return allowed === true;
  };
  return startJourneyCoordinator({runId, runnerIds, directory, authorize});
}
```

Compute the expected digest from an independently verified, read-only copy of the approved project and the supervisor’s scenario manifest. The SDK binds scenario IDs in execution order and resolves the frozen steps and dependency hashes without launching a browser or sending test requests. Pass an optional third argument, an abort signal, to cancel inspection. Keep the approved archive revision and engine version pinned separately. A digest reported by a worker cannot establish its own approval.

Pass the same callback as `authorize` in the options to `startJourneyTlsCoordinator` for remote workers. Only a literal `true` within three seconds permits the operation. A thrown error, timeout or any other return value denies access and disconnects the whole group. Keep the lookup fast and safe to repeat.

| Phase | When the coordinator checks access |
| --- | --- |
| `join` | Once the whole roster has connected, check every worker before releasing the group. |
| `dispatch` | Before each shared operation, including a snapshot read and the final `done` message. |
| `reply` | After an asynchronous operation completes, before delivering its result or error. A worker can lose access while waiting at a barrier or for a queue item. |

The coordinator does not poll idle workers. If a lease is revoked, have the supervisor call `await hub.close()` immediately to disconnect the group, including idle workers and blocked readers. A denied reply cannot undo an increment or dequeue that already happened. Reconcile the outcome before starting a new run.

## Time a distributed run

For a ramp, arrival rate or duration, supply the **same release timestamp** to every partition. Use Unix milliseconds in `MAXOPERF_RUN_START_RELEASED_AT` or `assignment.releasedAtUnixMs` in the SDK. Keep clocks synchronized. Set the timestamp once in the launcher before starting either process. A time up to 60 seconds ahead gives workers time to load their projects. The engine converts this timestamp to a monotonic clock once. Missing or invalid timestamps and expired duration windows fail before test traffic.

```yaml
execution:
  - scenario: shop
    concurrency: 4
    rampUp: 2s
    arrivalRate: 2
    duration: 10s
```

With two workers and fast requests, the first worker takes slots at 0, 1, 2 seconds and so on. The second takes 0.5, 1.5, 2.5 seconds and so on. The target is 20 iterations total. Ramp positions use the user's index across all browsers in the execution. The rate applies per execution. An idle or late worker skips missed slots. Workers do not borrow unused slots, so a slow request, an uneven split or a late launch can reduce the achieved rate. Time spent launching after release counts against duration. When the window closes, active iterations finish.

To reproduce the scheduling checks run `node --test test/journey-managed.test.mjs test/journey-pacing.test.mjs` after building. If requests start late, compare each worker's clock and launch time to the release timestamp before changing the requested rate.


The run ID supplies `${run.id}`. The writer emits managed v1 KPIs and errors with the assigned scenario identity. The supervisor owns authentication, run and worker attribution on the transport, and delivery. A local manifest grants no cloud permissions. To inspect an assertion failure, keep both LDJSON files even when the CLI exits unsuccessfully.

## Check the example

Run [shared-workers.yaml](../../examples/api/journey/shared-workers.yaml) from the directory containing `examples/`. Start `node examples/api/journey/server.mjs` in another terminal first.

```sh
miniperf run examples/api/journey/shared-workers.yaml --frozen
```

[Journey YAML reference](https://miniperf.io/library/ref-journey.html)
