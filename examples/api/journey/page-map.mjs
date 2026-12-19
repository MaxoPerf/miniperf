import {compileJourney} from '@maxoperf/miniperf';
import {fileURLToPath} from 'node:url';

// Start server.mjs first. This compiles live, including a real click.
const file=process.argv[2]??fileURLToPath(new URL('./live.yaml',import.meta.url));
const {suggestions}=await compileJourney(file,{
  live:true,suggestPages:true,signal:AbortSignal.timeout(30000)
});
for(const {scenario,path,page,matches} of suggestions){
  console.log(JSON.stringify({scenario,path,page,matches},null,2));
}
