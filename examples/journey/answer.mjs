import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {resolve} from 'node:path';

const file=resolve(process.argv[2]??'choose.yaml');
const signal=AbortSignal.timeout(60000);
await compileJourney(file,{
  signal,live:true,step:'choose-edition',
  async onQuestion(question){
    // Fixture-specific policy. Never blindly select the first item.
    if(question.path!=='steps[1]'||!question.options.some(o=>o.id==='hardcover'))
      throw Error('Review the available editions');
    return {questionId:question.id,optionId:'hardcover'};
  }
});
// Complete the remainder offline. Only the explicit replay repeats the click.
await compileJourney(file,{signal});
const report=await runJourney(file,{signal,frozen:true,directory:resolve('edition-results')});
console.log('Completed',report.completed,'iteration');
