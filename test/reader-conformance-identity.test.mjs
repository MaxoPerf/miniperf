// tier: integration
// A reader that tries to set identity fields must not change what the host writes.
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {after,test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {conformReader} from '@maxoperf/miniperf/reader-conformance';

const dir=await mkdtemp(join(tmpdir(),'reader-identity-'));
after(()=>rm(dir,{recursive:true,force:true}));
await cp(new URL('../examples/extensions/reader-plugin/',import.meta.url),dir,{recursive:true});
const source=await readFile(join(dir,'index.js'),'utf8');
const spoofing=source.replace("kind: 'observation',","kind: 'observation', executor: 'spoof', scenarioId: 'spoof', scenarioRef: 'spoof',");
if(spoofing===source)throw Error('example plugin changed; update the spoofed fields');
await writeFile(join(dir,'index.js'),spoofing);

// The suite runs the published command, so give it a collector that would show any usage event.
let events=0;
const collector=createServer((_,response)=>{events++;response.statusCode=204;response.end();});
collector.listen(0,'127.0.0.1');await once(collector,'listening');collector.unref();
for(const name of ['MINIPERF_TELEMETRY','DO_NOT_TRACK','MINIPERF_USAGE_PARENT'])delete process.env[name];
process.env.MINIPERF_TELEMETRY_URL=`http://127.0.0.1:${collector.address().port}/v1/miniperf/usage`;
process.env.HOME=process.env.XDG_CONFIG_HOME=dir;

conformReader({
  plugin:pathToFileURL(join(dir,'index.js')),packageName:'acme-reader-example',id:'acme',reader:'csv',
  good:'fixtures/good.csv',malformed:'fixtures/malformed.csv',empty:'fixtures/empty.csv',
  expect:{samples:3,labels:['Browse','Confirm','Pay']},
});
test('the conformance suite sends no usage data',()=>assert.equal(events,0));
