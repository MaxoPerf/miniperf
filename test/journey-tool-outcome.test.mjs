// tier: integration
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {runJourney} from '@maxoperf/miniperf';

// A call stopped by its own deadline or by a run cancel may already have applied.
const kinds={
  module:{tool:{module:'./tool.mjs'}},
  command:{tool:{command:process.execPath,args:['slow.mjs']}},
  mcp:{tool:{mcp:'peer'},server:{command:process.execPath}},
};
for(const [kind,{tool,server}] of Object.entries(kinds))for(const stop of ['deadline','run cancel'])
test(kind+' tool stopped by '+stop+' is recorded as uncertain',{timeout:20000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'tool-outcome-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const mark=join(root,'called');
  await writeFile(join(root,'tool.mjs'),`import {writeFile} from 'node:fs/promises';
export async function hold(args){await writeFile(args.file,'');await new Promise(done=>setTimeout(done,3000));}`);
  await writeFile(join(root,'slow.mjs'),`import {writeFileSync} from 'node:fs';
let raw='';for await(const chunk of process.stdin)raw+=chunk;
writeFileSync(JSON.parse(raw).arguments.file,'');setTimeout(()=>{},3000);`);
  const sdk=name=>JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/'+name));
  // Passed inline so the server's installed SDK imports stay out of the workspace pins.
  const peer=`import {writeFileSync} from 'node:fs';
import {Server} from ${sdk('server/index.js')};
import {StdioServerTransport} from ${sdk('server/stdio.js')};
import {CallToolRequestSchema} from ${sdk('types.js')};
const server=new Server({name:'peer',version:'1'},{capabilities:{tools:{}}});
server.setRequestHandler(CallToolRequestSchema,async request=>{
  writeFileSync(request.params.arguments.file,'');
  await new Promise(done=>setTimeout(done,3000));
  return {content:[{type:'text',text:'done'}]};
});
await server.connect(new StdioServerTransport());`;
  const file=join(root,'shop.yaml');
  await writeFile(file,JSON.stringify({
    ...(server&&{mcp:{servers:{peer:{...server,args:['--input-type=module','-e',peer]}}}}),
    tools:{shop:{...tool,...(stop==='deadline'&&{timeoutMs:1000})}},
    execution:[{scenario:'cart',concurrency:1,iterations:1}],
    scenarios:{cart:{steps:[{call:'shop.hold',with:{file:mark}}]}}
  }));
  const directory=join(root,'results'),cancel=new AbortController(),samples=[];
  const run=runJourney(file,{trustTools:true,directory,signal:cancel.signal,sample:s=>samples.push(s)}).catch(()=>{});
  if(stop==='run cancel'){
    for(let i=0;i<500;i++){
      if(await readFile(mark).then(()=>true,()=>false))break;
      await delay(10);
    }
    cancel.abort();
  }
  await run;
  const step=samples.find(s=>s.sampleKind==='step');
  assert.equal(step.error.code,'UNCERTAIN',JSON.stringify(samples));
  const outcomes=await readFile(join(directory,'journey-outcomes.jsonl'),'utf8');
  assert.match(outcomes,/"outcome":"uncertain"/);
});
