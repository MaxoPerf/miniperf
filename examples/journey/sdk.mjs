import {planJourney,compileJourney,runJourney} from '@maxoperf/miniperf';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';

const path='miniperf.yaml';
const signal=AbortSignal.timeout(60000);
console.log(planJourney(path));
const {generated}=await compileJourney(path,{signal});
if(generated.length) throw Error('Review model actions before running this example.');
const report=await runJourney(path,{
  signal, directory:join('.miniperf','results',randomUUID()),
  frozen:true, trustTools:true,
  sample:({label,outcome,elapsedMs})=>console.log(label,outcome,elapsedMs)
});
console.log(report);
