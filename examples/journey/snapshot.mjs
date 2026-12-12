import {compareFlowSources, pinJourneyFlows, planJourney, previewFlowSnapshot} from '@maxoperf/miniperf';
import {copyFile, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

// Work in a private copy of this fixture. A real user reviews the proposed
// files before giving the revision to pinJourneyFlows.
const root=await mkdtemp(join(tmpdir(),'miniperf-flow-example-'));
try {
  for(const name of ['guidance.yaml','style.md','reserve.yaml']){
    await copyFile(new URL(name,import.meta.url),join(root,name));
  }
  const file=join(root,'guidance.yaml');
  const first=previewFlowSnapshot(file,'reader');
  assert.deepEqual(first.added,['reserve.yaml','style.md']);
  await pinJourneyFlows(file,'reader',first.revision);
  await writeFile(join(root,'style.md'),'Use the updated library guide.\n');
  await rm(join(root,'reserve.yaml'));
  const change=compareFlowSources(file,'reader',undefined,'style.md');
  assert.deepEqual(change.changed,['style.md']);
  console.log(change.sources);
  await pinJourneyFlows(file,'reader',change.revision,undefined,'style.md');
  await rm(join(root,'style.md'));
  const rollback=previewFlowSnapshot(file,'reader',first.snapshot);
  await pinJourneyFlows(file,'reader',rollback.revision,first.snapshot);
  const [restored]=planJourney(file,{explain:true});
  assert.equal(restored.flowSnapshot,first.snapshot);
  console.log('Restored',restored.flowSnapshot,restored.resolution[0].id);
} finally {
  await rm(root,{recursive:true,force:true});
}
