import {createJourneyProvider, runJourney} from '@maxoperf/miniperf';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

const signal=AbortSignal.timeout(90000);
const compileProvider=createJourneyProvider({
  provider:'local',model:'writer',endpoint:'http://127.0.0.1:8080/v1',signal
});
const runtimeProvider=createJourneyProvider({
  provider:'local',model:'reader',endpoint:'http://127.0.0.1:8081/v1',signal
});
const file=fileURLToPath(new URL('./providers.yaml',import.meta.url));
const result=await runJourney(file,{
  signal,compileProvider,runtimeProvider,providerId:'local/writer',
  directory:'.miniperf/results/'+randomUUID(),
  // Immediate execution is only appropriate for this isolated demo with trusted models.
  allowGenerated:true
});
console.log(JSON.stringify(result));
