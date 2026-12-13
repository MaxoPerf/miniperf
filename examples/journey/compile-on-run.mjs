import {runJourney} from '@maxoperf/miniperf';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const file=fileURLToPath(new URL('./compile-on-run.yaml',import.meta.url));
let calls=0;
const compileProvider={
  async compile(prompt){
    calls++;
    assert.match(prompt,/Use both reservation controls\nReserve a book and check the reservation status and button label/);
    assert.match(prompt,/click, assertText, assertText/);
    return [
      {click:{css:"#reserve"}},
      {assertText:{locators:[{by:'id',value:'previous-status'},{by:'css',value:'output#status'}],expected:'Reserved'}},
      {assertText:{css:'button#reserve',expected:'Reserve book'}}
    ];
  }
};
for(const run of [1,2]){
  const result=await runJourney(file,{
    signal:AbortSignal.timeout(30000),compileProvider,providerId:'fixture',
    directory:'.miniperf/results/'+randomUUID(),
    // This local compiler returns only the fixed click and two checks above.
    allowGenerated:true
  });
  assert.equal(result.completed,1);
  assert.equal(result.failed,0);
  assert.equal(calls,run);
  console.log(JSON.stringify({run,calls,completed:result.completed,failed:result.failed}));
}
