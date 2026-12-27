// tier: e2e
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {missingBrowserDriver} from './fixtures/control-browser-tools.mjs';

const cli=resolve('dist/cli.js');
const chrome=!process.env.MINIPERF_TEST_CHROME&&'Set MINIPERF_TEST_CHROME to a Chrome executable';
const seen=[],resetAt='2099-01-01T00:00:00Z';
let gate,asked=0;
// The page changes once the server answers /gate, which it does while the model thinks.
const page=change=>`<input aria-label="Amount"><button onclick="fetch('/bought')">Buy</button>`+
  (change?`<script>fetch('/gate').then(()=>{${change}})</script>`:'');
const server=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  seen.push(req.url);
  if(req.url==='/gate'){gate=res;return;}
  if(req.url.startsWith('/v1/chat')){
    asked++;
    // The other part is the screenshot.
    const {evidence}=JSON.parse(JSON.parse(raw).messages.at(-1).content.find(part=>part.type==='text').text);
    if(gate){gate.end();gate=undefined;await pause(500);}
    const {observationId,mode,elements}=evidence;
    const decision=mode==='decide'?{schemaVersion:3,kind:'decision',value:true}:
      {schemaVersion:2,kind:'action',op:'click',targetRef:elements.find(item=>item.name==='Buy').ref};
    return res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({decision:{...decision,observationId}})}}]}));
  }
  if(req.url.endsWith('/admit'))return res.end(JSON.stringify({code:'admitted',remaining:30,freeRemaining:1,resetAt,expiresAt:resetAt,
    token:'t'.repeat(43),execution:createHash('sha256').update(raw).digest('hex')}));
  if(req.url.endsWith('/evaluate'))return res.end(JSON.stringify({code:'exhausted',resetAt}));
  if(req.url.endsWith('/cancel'))return res.end('{"code":"cancelled"}');
  res.setHeader('content-type','text/html');
  // A custom element the snapshot cannot read, and a page whose policy blocks the style sheet of the mask.
  if(req.url==='/card')return res.end('<my-card></my-card>'+page());
  if(req.url==='/csp'){res.setHeader('content-security-policy',"style-src 'none'");return res.end(page());}
  res.end(page({'/moving':"document.querySelector('button').textContent='Sold'",
    '/unreadable':"document.body.append(document.createElement('my-card'))"}[req.url]));
}).listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const dir=await mkdtemp(join(tmpdir(),'tier-errors-'));
after(async()=>{
  server.closeAllConnections();server.close();
  await rm(dir,{recursive:true,force:true});
});

const local=['--runtime-provider','local','--runtime-model','m','--runtime-endpoint',origin+'/v1'];
/** Runs the steps with the real command. Returns its exit code, its text and the codes of its receipts. */
async function run(name,steps,{flags=local,execution={},env={},...more}={}){
  seen.length=asked=0;
  await writeFile(join(dir,name+'.yaml'),JSON.stringify({version:1,
    execution:[{executor:'browser',scenario:'shop',iterations:1,...execution}],scenarios:{shop:{steps}},...more}));
  const child=spawn(process.execPath,[cli,'run',name+'.yaml',...flags,'--output',name+'-out','--plain'],
    {cwd:dir,env:{...process.env,...env},timeout:40000});
  let text='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{text+=chunk;});
  const [code]=await once(child,'close');
  const file=(await readdir(join(dir,name+'-out')).catch(()=>[])).find(item=>item.endsWith('.ai.ldjson'));
  const receipts=file?(await readFile(join(dir,name+'-out',file),'utf8')).trim().split('\n').map(line=>JSON.parse(line).reasonCode):[];
  return {code,text,receipts};
}
const act={ai:{mode:'runtime',action:'act',instruction:'Buy it'}};

// feature: errorCodes/RUNTIME_AI_TARGET_CHANGED
test('RUNTIME_AI_TARGET_CHANGED refuses the click when the button changed while the model answered',{skip:chrome,timeout:45000},async()=>{
  const result=await run('changed',[{go:origin+'/moving'},act]);
  assert.equal(result.code,1);
  assert.deepEqual(result.receipts,['RUNTIME_AI_TARGET_CHANGED'],result.text);
  assert.equal(asked,1);
  assert.ok(!seen.includes('/bought'));
  // The same step clicks on a page that stands still.
  const still=await run('still',[{go:origin+'/still'},act,{pauseFor:'300ms'}]);
  assert.deepEqual([still.code,still.receipts],[0,['clicked']],still.text);
  assert.ok(seen.includes('/bought'));
});

// feature: errorCodes/RUNTIME_AI_INVALID_STEP
test('RUNTIME_AI_INVALID_STEP refuses a runtime input that is not text',{skip:chrome,timeout:45000},async()=>{
  const result=await run('invalid',[{go:origin+'/still'},{ai:{mode:'runtime',action:'type',instruction:'Type the amount',input:'${config.amount}'}}],
    {config:{amount:5}});
  assert.equal(result.code,1);
  assert.match(result.text,/RUNTIME_AI_INVALID_STEP/);
  assert.equal(asked,0);
});

// feature: errorCodes/RUNTIME_AI_UNISOLATED_EVIDENCE
test('RUNTIME_AI_UNISOLATED_EVIDENCE keeps a secret away from a project that mixes AI conditions and steps',{skip:chrome,timeout:45000},async()=>{
  const result=await run('unisolated',[{go:origin+'/still'},act,{decide:{ai:'Sold?'},save:'sold'}],
    {flags:[...local,'--secret','SHOP_PASSWORD'],env:{SHOP_PASSWORD:'synthetic-secret-value'}});
  assert.equal(result.code,1);
  assert.match(result.text,/RUNTIME_AI_UNISOLATED_EVIDENCE/);
  assert.doesNotMatch(result.text,/synthetic-secret-value/);
  assert.equal(asked,0);
  assert.ok(!seen.includes('/bought'));
});

// feature: errorCodes/RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED
test('RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED ends the step when the allowance runs out during the run',{skip:chrome,timeout:45000},async()=>{
  const result=await run('free',[{go:origin+'/still'},act],{flags:['--runtime-provider','maxoperf','--runtime-endpoint',origin]});
  assert.equal(result.code,1);
  assert.deepEqual(result.receipts,['RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED'],result.text);
  assert.deepEqual(seen.filter(path=>path.startsWith('/v1')).map(path=>path.split('/').at(-1)),['admit','evaluate','cancel']);
  assert.ok(!seen.includes('/bought'));
});

// feature: errorCodes/RUNTIME_AI_RECEIPT_UNCONFIRMED
test('RUNTIME_AI_RECEIPT_UNCONFIRMED replaces a decision that the k6 browser never acknowledged',
  {skip:chrome||missingBrowserDriver('k6-browser'),timeout:45000},async()=>{
    const result=await run('unconfirmed',[{go:origin+'/unreadable'},{if:{ai:'For sale?'},then:[{click:'button'}]}],
      {execution:{driver:'k6-browser'},flags:[...local,'--allow-generated']});
    assert.equal(result.code,1);
    assert.deepEqual(result.receipts,['RUNTIME_AI_RECEIPT_UNCONFIRMED','RUNTIME_AI_RECEIPT_UNCONFIRMED'],result.text);
    assert.match(result.text,/Check effects and charges before retrying/);
    assert.equal(asked,1);
    assert.ok(!seen.includes('/bought'));
  });

const ask=[{if:{ai:'For sale?'},then:[{click:'button'}]}];
// The model says yes, then Chrome refuses the selector at once: a failure that is none of the named page failures.
const broken=[{if:{ai:'For sale?'},then:[{click:'button:nth-match(('}]}];
const k6Browser={skip:chrome||missingBrowserDriver('k6-browser'),timeout:45000};
const k6Run=(name,page,steps=ask)=>run(name,[{go:origin+page},...steps],{execution:{driver:'k6-browser'},flags:[...local,'--allow-generated']});

// feature: errorCodes/RUNTIME_AI_PAGE_SNAPSHOT_FAILED
test('RUNTIME_AI_PAGE_SNAPSHOT_FAILED names a page that the k6 browser cannot read',k6Browser,async()=>{
  const result=await k6Run('snapshot','/card');
  assert.equal(result.code,1,result.text);
  assert.ok(result.receipts.includes('RUNTIME_AI_PAGE_SNAPSHOT_FAILED'),result.text+result.receipts);
  assert.ok(!result.receipts.includes('RUNTIME_AI_CONTROL_FAILED'),result.receipts.join());
  assert.equal(asked,0);
});

// feature: errorCodes/RUNTIME_AI_MASK_OVERLAY_FAILED
test('RUNTIME_AI_MASK_OVERLAY_FAILED names a page that blocks the mask over private fields',k6Browser,async()=>{
  const result=await k6Run('mask','/csp');
  assert.equal(result.code,1,result.text);
  assert.ok(result.receipts.includes('RUNTIME_AI_MASK_OVERLAY_FAILED'),result.text+result.receipts);
  assert.ok(!result.receipts.includes('RUNTIME_AI_CONTROL_FAILED'),result.receipts.join());
  assert.equal(asked,0);
});

// feature: errorCodes/RUNTIME_AI_BROWSER_FAILED
test('RUNTIME_AI_BROWSER_FAILED names any other failure of the page in the k6 browser',k6Browser,async()=>{
  const result=await k6Run('browser','/still',broken);
  assert.equal(result.code,1,result.text);
  assert.ok(result.receipts.includes('RUNTIME_AI_BROWSER_FAILED'),result.text+result.receipts);
  assert.ok(!result.receipts.includes('RUNTIME_AI_CONTROL_FAILED'),result.receipts.join());
  assert.ok(!seen.includes('/bought'));
});
