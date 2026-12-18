import {runJourney, startJourneyCoordinator} from '@maxoperf/miniperf';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const file = fileURLToPath(new URL('./shared-workers.yaml', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'mp-'));
const runId = 'demo';
const runnerIds = ['worker-0', 'worker-1'];
const signal = AbortSignal.timeout(20000);

try {
  const local = await runJourney(file, {frozen: true, directory: join(root, 'local'), signal});
  assert.equal(local.completed, 2);
  assert.equal(local.failed, 0);

  const manifestPath = join(root, 'manifest.json');
  const scenarioId = 'scn-0000000001';
  await writeFile(manifestPath, JSON.stringify({
    version: 1,
    scenarios: [{
      executionIndex: 0, executor: 'journey', scenarioRef: 'handoff',
      scenarioId, artifactStem: '00-' + scenarioId,
    }],
  }), {mode: 0o600});

  // Each run starts with empty queues and the YAML counter defaults.
  // Use a fresh coordinator after a failed or canceled run.
  const hub = await startJourneyCoordinator({runId, runnerIds, directory: root});
  try {
    // Start both partitions before waiting. Each one needs its peer to reach the barrier.
    const results = await Promise.allSettled(runnerIds.map((runnerId, index) =>
      runJourney(file, {
        frozen: true, directory: join(root, runnerId), signal,
        assignment: {
          runId, runnerId, manifestPath,
          partition: {index, count: runnerIds.length},
          shared: {path: hub.path, token: hub.tokens[index]},
        },
      }),
    ));
    const completed = results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      assert.equal(result.value.failed, 0);
      return result.value.completed;
    });
    assert.deepEqual(completed, [1, 1]);
    console.log(JSON.stringify({localCompleted: local.completed, completedByWorker: completed}));
  } finally {
    await hub.close();
  }
} finally {
  await rm(root, {recursive: true, force: true});
}
