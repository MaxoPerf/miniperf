import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {relayJourneyWorker} from '@maxoperf/miniperf';

export async function launchPartition({cli, file, output, manifestPath, identity, shared, signal}) {
  const {runId, runnerId, partition: {index, count}} = identity;
  const child = spawn(process.execPath, [
    cli, 'run', file, '--frozen', '--worker-partition', index + '/' + count,
    '--output', output, '--json'
  ], {
    stdio: ['ignore', 'inherit', 'inherit', 'ignore', 'pipe'],
    env: {PATH: process.env.PATH, MAXOPERF_RUN_ID: runId, MAXOPERF_RUNNER_ID: runnerId,
      MAXOPERF_SCENARIO_MANIFEST: manifestPath, MAXOPERF_SHARED_FD: '4'}
  });

  let relay;
  try {
    relay = relayJourneyWorker(child.stdio[4], shared, identity, signal);
    const [code] = await once(child, 'close');
    if (code !== 0) throw Error('Partition failed');
  } finally {
    relay?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}
