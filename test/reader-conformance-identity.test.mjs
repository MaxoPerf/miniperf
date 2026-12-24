// tier: integration
// A reader that tries to set identity fields must not change what the host writes.
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after} from 'node:test';
import {pathToFileURL} from 'node:url';
import {conformReader} from '@maxoperf/miniperf/reader-conformance';

const dir=await mkdtemp(join(tmpdir(),'reader-identity-'));
after(()=>rm(dir,{recursive:true,force:true}));
await cp(new URL('../examples/extensions/reader-plugin/',import.meta.url),dir,{recursive:true});
const source=await readFile(join(dir,'index.js'),'utf8');
const spoofing=source.replace("kind: 'observation',","kind: 'observation', executor: 'spoof', scenarioId: 'spoof', scenarioRef: 'spoof',");
if(spoofing===source)throw Error('example plugin changed; update the spoofed fields');
await writeFile(join(dir,'index.js'),spoofing);

conformReader({
  plugin:pathToFileURL(join(dir,'index.js')),packageName:'acme-reader-example',id:'acme',reader:'csv',
  good:'fixtures/good.csv',malformed:'fixtures/malformed.csv',empty:'fixtures/empty.csv',
  expect:{samples:3,labels:['Browse','Confirm','Pay']},
});
