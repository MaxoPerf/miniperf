import {previewJourneyBundle, packJourney, unpackJourney, diffJourneyBundle} from '@maxoperf/miniperf';
import {resolve,join} from 'node:path';

const [entry,output,reviewed]=process.argv.slice(2);
if(!entry) throw Error('Pass the project YAML, then optionally an existing output directory and a reviewed revision.');
const manifest=previewJourneyBundle(entry);
if(!output || !reviewed) {
  console.log(JSON.stringify(manifest,null,2));
} else {
  const bundle=resolve(output,'bundle.json');
  const workspace=resolve(output,'workspace');
  await packJourney(entry,bundle,reviewed);
  await unpackJourney(bundle,workspace,reviewed);
  const changes=await diffJourneyBundle(join(workspace,manifest.entry),bundle);
  if(changes.local!==changes.bundle) throw Error('Workspace differs from the reviewed bundle.');
  console.log(JSON.stringify(changes,null,2));
}
