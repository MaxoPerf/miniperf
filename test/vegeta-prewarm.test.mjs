import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const archive = process.env.MINIPERF_NATIVE_VEGETA_ARCHIVE;

test('Vegeta prewarm and automatic first run share a verified cache with offline and cohort runs', {
  timeout: 60000, skip: !archive && 'Requires the released Vegeta archive',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'vegeta-prewarm-'));
  t.after(() => rm(cwd, {force:true, recursive:true}));
  const bytes = await readFile(archive);
  let downloads = 0, requests = 0;
  const server = createServer((req, res) => {
    if (req.url.startsWith('/mirror/')) {
      downloads++;
      res.end(bytes);
    } else {
      requests++;
      res.end('ok');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const env = {...process.env, PATH:cwd, HOME:cwd, XDG_CACHE_HOME:join(cwd, 'unused')};
  for (const key of ['MINIPERF_VEGETA_PATH','MINIPERF_DISABLE_DOWNLOADS','TAURUS_DISABLE_DOWNLOADS']) delete env[key];
  async function run(settings, load, ...args) {
    await writeFile(join(cwd, 'test.yaml'), stringify({
      modules: {'install-checker':{include:['vegeta']}, vegeta:{mirror:origin+'/mirror',...settings}},
      execution:[{executor:'vegeta',scenario:'shop',throughput:1,...load}],
      scenarios:{shop:{requests:[origin+'/books']}},
    }));
    return promisify(execFile)(process.execPath, [cli,...args,'test.yaml'], {cwd,env,signal:t.signal});
  }
  const timed = {holdFor:'1s'};
  const prewarm = await run({cacheDir:'tools'}, timed, '--install-tools');
  assert.match(prewarm.stdout+prewarm.stderr,/vegeta: 12[.]13[.]0 \(managed\)/);
  assert.deepEqual([downloads,requests],[1,0]);
  await run({'cache-dir':'tools','downloads-disabled':true}, timed, '-install-tools');
  assert.deepEqual([downloads,requests],[1,0]);
  await run({cacheDir:'tools',downloadsDisabled:true}, timed);
  await run({'cache-dir':'tools','downloads-disabled':true}, {iterations:1, concurrency:1, cohortControl:{maxVus:1}});
  assert.deepEqual([downloads,requests],[1,2]);
  await assert.rejects(run({cacheDir:'empty',downloadsDisabled:true},timed),
    err=>/offline cache/i.test(err.stdout+err.stderr));
  assert.deepEqual([downloads,requests],[1,2]);
  await run({cacheDir:'empty'},timed);
  assert.deepEqual([downloads,requests],[2,3]);
});
