import {activateJourneyCompilation,compareJourneyCompilation} from '@maxoperf/miniperf';

const [file,bundle,scenario,revision,backup]=process.argv.slice(2);
if(!file||!bundle||!scenario||Boolean(revision)!==Boolean(backup)){
  throw Error('Pass project.yaml, a saved bundle, a scenario and optionally a reviewed revision and a new backup.json.');
}
const result=revision
  ? await activateJourneyCompilation(file,bundle,{scenario,revision,backup})
  : await compareJourneyCompilation(file,bundle,{scenario});
console.log(JSON.stringify(result,null,2));
