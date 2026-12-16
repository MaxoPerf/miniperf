import { spawnSync } from 'node:child_process';
import { affected } from '../test-affected.mjs';

const profiles = {
  classic: [
    ['compat-sample-meaning', '^(a request cap|native classic mixed KPIs)', 2],
    ['import-siege', '^real Siege live observations', 1],
    ['import-vegeta', '^native Vegeta encode output', 1],
    ['classic-ab', '^ab executes loopback', 1],
    ['ab-exchanges', '^native AB exchange-v1', 1],
    ['ab-outcomes', '^native AB single-response', 1],
    ['ab-population', '^native AB CLI pools uniform', 1],
    ['classic-http-options', '^(Siege|ApacheBench) CLI', 2],
    ['classic-siege', '^(native siege|Siege CLI runs explicit GET)', 3],
    ['classic-tsung', '^actual Tsung', 1],
    ['classic-vegeta', '^(actual vegeta|native HTTP targets|project-relative Vegeta)', 3],
    ['vegeta-scenario', '^(native Vegeta|generated targets without shared headers)', 5],
    ['vegeta-cohort', '^native Vegeta finite cohort', 2],
    ['vegeta-evidence', '^native Vegeta CLI', 3],
    ['native-load-cli', '^CLI launches native (ab|siege|tsung|vegeta|external) ', 5],
  ],
  python: [
    ['compat-sample-meaning', '^native python mixed KPIs', 1],
    ['compat-correlated-http', '^Locust supports CSV query values', 1],
    ['import-locust', '^offline import matches a real MiniPerf Locust', 1],
    ['load-molotov', '^Molotov maps scenario', 1],
    ['import-molotov', '^real Molotov replay', 1],
    ['load', '^(molotov native scenario|molotov honors two processes|locust native script)', 3],
    ['locust-header-assertions', '^Locust generated ', 1],
    ['locust-schedule', '^Locust ', 7],
    ['locust-master', '^Locust master ', 5],
    ['locust-live-control', '^native Locust control', 2],
    ['locust-managed-limit', '^', 4],
    ['load-python-evidence', '^native (Locust|Molotov)', 2],
    ['native-load-cli', '^CLI launches native (locust|molotov) ', 2],
  ],
  jvm: [
    ['compat-correlated-http', '^gatling correlates', 1],
    ['import-grinder', '^offline replay matches the live reader after the real Grinder', 1],
    ['gatling-basic-http', '^portable Gatling sends', 1],
    ['classic-gatling', '^native Gatling', 2],
    ['gatling-ko', '^native Gatling KO', 4],
    ['gatling-portable-evidence', '^portable (Gatling retains|capture honors)', 3],
    ['gatling-body-cli', '^generated Gatling ', 3],
    ['gatling-correlation', '^generated Gatling ', 7],
    ['gatling-feeders-cli', '^generated Gatling ', 3],
    ['gatling-generated-cli', '^(generated Gatling CLI|default Gatling load)', 3],
    ...['3[.]9[.]5 runs','JAR selects','source directory','rejects ambiguous','compiles Scala'].map(mode =>
      ['gatling-native-inputs', '^standalone Gatling ' + mode, 1]),
    ['classic-grinder', '^native Grinder', 1],
    ['native-load-cli', '^CLI launches native (gatling|grinder) ', 2],
  ],
};

const profile = process.argv[2];
if (!Object.hasOwn(profiles, profile)) throw new Error('Choose a qualification profile: classic, python or jvm');
const isAffected = affected();
for (const [suite, pattern, expected] of profiles[profile]) {
  if (!isAffected(`test/${suite}.test.mjs`)) { console.log(`Not affected, not run: ${suite}`); continue; }
  const args = ['--test', '--test-reporter=tap', '--test-concurrency=1', '--test-name-pattern', pattern, `test/${suite}.test.mjs`];
  const result = spawnSync(process.execPath, args, {encoding:'utf8', timeout:180_000});
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  const passed = Number(/^# pass (\d+)$/m.exec(result.stdout)?.[1]);
  const skipped = Number(/^# skipped (\d+)$/m.exec(result.stdout)?.[1]);
  if (result.error || result.status !== 0 || passed !== expected || skipped !== 0) {
    throw new Error(`${profile}/${suite} expected ${expected} passing native workloads and zero skips`);
  }
}
