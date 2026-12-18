import {createJourneyProvider, runJourney} from '@maxoperf/miniperf';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

// Share one cancellation deadline across the run and both provider roles.
const signal=AbortSignal.timeout(90000);
const compileProvider=createJourneyProvider({
  provider:'local',model:'writer',stream:process.argv.includes('--compile-stream'),endpoint:'http://127.0.0.1:8080/v1',signal
});
const runtimeProvider=createJourneyProvider({
  provider:'local',model:'reader',stream:process.argv.includes('--runtime-stream'),endpoint:'http://127.0.0.1:8081/v1',signal
});
const file=fileURLToPath(new URL('./providers.yaml',import.meta.url));
const result=await runJourney(file,{
  signal,compileProvider,runtimeProvider,providerId:'local/writer',
  directory:'.miniperf/results/'+randomUUID(),
  // Immediate execution is only appropriate for this isolated demo with trusted models.
  allowGenerated:true
});
console.log(JSON.stringify(result));
