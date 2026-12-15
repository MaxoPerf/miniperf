import {previewJourneyFreeze,freezeJourney} from '@maxoperf/miniperf';
import {fileURLToPath} from 'node:url';

const file=fileURLToPath(new URL('./compile-on-run.yaml',import.meta.url));
const [revision,output,...extra]=process.argv.slice(2);
if(extra.length || Boolean(revision)!==Boolean(output))
  throw Error('Use freeze.mjs for preview, then freeze.mjs INPUT_REVISION NEW_DIRECTORY after review.');
const result=revision?await freezeJourney(file,output,revision):await previewJourneyFreeze(file);
console.log(JSON.stringify(result,null,2));
