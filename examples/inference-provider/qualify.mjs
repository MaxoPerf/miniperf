// Gate a release on one inference adapter. Only `passed` certifies a check; nothing falls back to another provider.
// Sends synthetic data only.
//   node qualify.mjs codex compile vision runtime-tools cancel
//   MODEL=llama3 ENDPOINT=http://127.0.0.1:11434/v1 node qualify.mjs local compile
//   MODEL=m ENDPOINT=https://gateway.example.com/v1 KEY_HEADER=api-key API_KEY=... node qualify.mjs byo compile
import {probeJourneyProvider} from '@maxoperf/miniperf';

const [provider, ...checks] = process.argv.slice(2);
if (!provider || !checks.length) {
  console.error('usage: node qualify.mjs PROVIDER CHECK [CHECK...]');
  process.exit(2);
}
const {MODEL: model, ENDPOINT: endpoint, API_KEY: apiKey, KEY_HEADER: apiKeyHeader} = process.env;
let certified = true;
for (const check of checks) {
  const options = {provider, model, endpoint, apiKey, apiKeyHeader, signal: AbortSignal.timeout(120000)};
  const {status, elapsedMs} = await probeJourneyProvider(options, check, true);
  console.log(JSON.stringify({provider, check, status, elapsedMs}));
  certified &&= status === 'passed';
}
process.exitCode = certified ? 0 : 1;
