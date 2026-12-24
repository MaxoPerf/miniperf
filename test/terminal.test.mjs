// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { ResultAggregator } from '../dist/results.js';
import { renderTerminal, attachTerminal } from '../dist/terminal/index.js';
import { EventEmitter } from 'node:events';

const sample = (ms, outcome, label = 'checkout') => ({timestampMs:1000,scenarioId:'cart',scenarioRef:'cart',executor:'jmeter',label,sampleKind:'transaction',outcome,elapsedMs:ms,...(outcome==='failed_error_code'?{error:{code:'503',message:'unavailable'}}:{})});
const aggregate = () => { const a = new ResultAggregator(); for(let i=0;i<19;i++)a.add(sample(10,'passed')); a.add(sample(1000,'failed_error_code')); return a; };

// feature: modules/console
test('canonical summary, outcome filters and distinct empty states', () => {
  const a=aggregate(); const s={aggregator:a,status:'running',filter:'all',selectedId:'cart'};
  const wide=renderTerminal(s,160,48); assert.match(wide,/20/); assert.match(wide,/p95\s+10 ms/i); assert.match(wide,/p99\s+1000 ms/i); assert.match(wide,/503/);
  assert.match(renderTerminal({...s,filter:'passed'},80,24),/19/);
  assert.match(renderTerminal({...s,filter:'failed_assertion'},80,24),/No assertion-classified transactions/);
  assert.match(renderTerminal({...s,aggregator:new ResultAggregator()},80,24),/Waiting for samples/);
});

test('keyboard filters and graceful stop; restores raw mode and handles resize', () => {
  class Input extends EventEmitter {isTTY=true; raw=[]; setRawMode(v){this.raw.push(v)} resume(){} pause(){}}
  class Output extends EventEmitter {isTTY=true; columns=80; rows=24; text=''; write(v){this.text+=v;return true}}
  const input=new Input(), output=new Output();let stopped=0;
  const ui=attachTerminal({aggregator:aggregate(),input,output,onStop:()=>{stopped++}});
  input.emit('data',Buffer.from('f'));assert.match(output.text,/Passed/);
  output.columns=160;output.rows=48;output.emit('resize'); assert.match(output.text,/▶ cart/);
  input.emit('data',Buffer.from('\x03'));assert.equal(stopped,1);
  ui.finish('completed'); ui.dispose();assert.deepEqual(input.raw,[true,false]);
});

test('a long scenario list keeps the selected row, its evidence, the active panel and keyboard footer visible', () => {
  const aggregator = new ResultAggregator();
  for (let i=0; i<80; i++) {
    const name='checkout-'+String(i).padStart(2,'0');
    aggregator.add({...sample(i,'failed_error_code'),scenarioId:name,scenarioRef:name});
  }
  for (const columns of [80,160]) {
    for (const selectedId of ['checkout-00','checkout-40','checkout-79']) {
      const frame=renderTerminal({aggregator,selectedId,status:'saved',filter:'all',detail:true,
        evidenceEnabled:false,panelText:'Client extension'},columns,24);
      assert.match(renderTerminal({aggregator,selectedId,status:'saved',filter:'all'},columns,24),new RegExp('▶ '+selectedId));
      assert.match(frame,new RegExp('Selected scenario / '+selectedId));
      assert.match(frame,/Error 503/);
      assert.match(frame,/Client extension/);
      assert.match(frame,/q exit/);
      assert.ok(frame.split('\n').length<=24);
    }
  }
});

test('non-tty emits no control sequences or raw mode',()=>{
 const input=new EventEmitter();const output={isTTY:false,text:'',write(v){this.text+=v;return true}};
 const ui=attachTerminal({aggregator:aggregate(),input,output});ui.refresh();ui.finish('completed');ui.dispose();assert.equal(output.text,'');
});

test('interactive styling follows terminal capabilities and NO_COLOR, and never relays terminal commands from labels', t=>{
 const saved={NO_COLOR:process.env.NO_COLOR,TERM:process.env.TERM};
 t.after(()=>{for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
 class Input extends EventEmitter {isTTY=true;setRawMode(){}resume(){}pause(){}}
 class Output extends EventEmitter {isTTY=true;columns=120;rows=24;text='';getColorDepth(){return 8;}write(v){this.text+=v;return true;}}
 const a=new ResultAggregator();a.add({...sample(10,'passed'),scenarioRef:'cart\x1b[2Jshape'});
 function render(){
   const output=new Output();const ui=attachTerminal({aggregator:a,input:new Input(),output});
   try {ui.finish('failed');return output.text;} finally {ui.dispose();}
 }
 process.env.TERM='xterm-256color';delete process.env.NO_COLOR;
 assert.match(render(),/\x1b\[1;31mminiperf/);assert.doesNotMatch(render(),/cart\x1b\[2J/);
 process.env.NO_COLOR='1';assert.doesNotMatch(render(),/\x1b\[[\d;]+m/);
 delete process.env.NO_COLOR;process.env.TERM='dumb';assert.doesNotMatch(render(),/\x1b\[[\d;]+m/);
});

test('saved outcome rows retain their exchange and use the latest transaction second',()=>{
 const a=new ResultAggregator();
 const row={timestamp:0,source_kind:'kpi',scenario_id:'cart',executor:'k6',label:'checkout',
   count:1,rt_hist:{'20':1},sum_rt_ms:20,sumsq_rt_ms:400,min_rt_ms:20,max_rt_ms:20};
 a.addHistoricalRows([{...row,outcome:'all'},{...row,outcome:'failed_error_code'},
   {...row,timestamp:100,sample_kind:'request',outcome:'all'}],
   [{timestamp:0,scenario_id:'cart',executor:'k6',label:'checkout',responseCode:'503',responseMessage:'timeout',errorType:'error',sample_count:1}]);
 const body={scenario_id:'cart',scenario_ref:'cart',label_id:'checkout',executor:'k6',sample_label:'checkout',response_code:'503',response_message:'timeout',
   role:'first',request:{method:'GET',url:'/checkout',body_text:null},response:{status:503,body_text:'try later'}};
 const frame=renderTerminal({aggregator:a,status:'saved',selectedId:'cart',filter:'failed_error_code',
   detail:true,evidence:[body],evidenceEnabled:true},120,24);
 assert.match(frame,/Latest second p95 20 ms/);
 assert.match(frame,/Matching error group/);
 assert.match(frame,/try later/);
});

test('captured exchanges require opt in and are labelled related',()=>{
 const evidence=[{scenario_id:'cart',scenario_ref:'cart',label_id:'checkout',executor:'jmeter',sample_label:'checkout',response_code:'503',response_message:'redacted',role:'first',request:{method:'GET',url:'https://fixture.invalid',body_text:null,body_bytes:0,body_availability:'known_empty'},response:{status:503,body_text:'try later',body_bytes:9,body_availability:'captured',body_encoding:'utf-8'}}];
 const state={aggregator:aggregate(),status:'running',filter:'all',selectedId:'cart',detail:true,evidence};
 assert.match(renderTerminal(state,80,24),/capture is off/i);
 const shown=renderTerminal({...state,evidenceEnabled:true},80,24);
 assert.match(shown,/related sample/i);assert.match(shown,/try later/);assert.match(shown,/known_empty/);
});

test('control scope change clears draft; confirmation sends a scoped, revisioned command',async()=>{
 class Input extends EventEmitter {isTTY=true;setRawMode(){} resume(){} pause(){}}
 class Output extends EventEmitter {isTTY=true;columns=100;rows=30;text='';write(v){this.text+=v;return true}}
 const input=new Input(),output=new Output(),sent=[];
 const targets=['one','two'].map((runnerId)=>({actorId:runnerId,runId:'run',sessionId:'session',runnerId,scenarioId:'cart',revision:4,observed:{workers:2},capabilities:[{kind:'concurrency'}]}));
 const controls={targets:()=>targets,command:async(id,command)=>{sent.push({id,command});return {...command,status:'applied',mechanism:'native',observed:{workers:command.target}}}};
 const ui=attachTerminal({aggregator:aggregate(),input,output,controls});ui.refresh();
 const key=s=>input.emit('data',Buffer.from(s));
 key('c');key('4');key('t');key('\r');assert.equal(sent.length,0);assert.match(output.text,/enter a concurrency value/i);
 key('3');key('\r');assert.match(output.text,/Confirm this change/);key('y');await new Promise(r=>setImmediate(r));
 assert.equal(sent.length,1);assert.equal(sent[0].id,'two');assert.equal(sent[0].command.target,3);assert.deepEqual(sent[0].command.selector,{runnerId:'two',scenarioId:'cart'});assert.equal(sent[0].command.previousRevision,4);assert.match(output.text,/applied/);ui.dispose();
});

test('panel failures and evidence read errors stay inside terminal and preserve cleanup', async()=>{
 class Input extends EventEmitter {isTTY=true; raw=[];setRawMode(v){this.raw.push(v)} resume(){} pause(){}}
 class Output extends EventEmitter {isTTY=true;columns=100;rows=30;text='';write(v){this.text+=v;return true}}
 const input=new Input(),output=new Output();let calls=0;
 const ui=attachTerminal({aggregator:aggregate(),input,output,evidenceEnabled:true,evidence:()=>{calls++;throw new Error('cannot read')},panels:[{id:'p',title:'Custom',render:()=>{throw new Error('panel failed')}}]});
 ui.refresh();assert.equal(calls,0);input.emit('data',Buffer.from('e'));assert.match(output.text,/Exchange unavailable: cannot read/);
 input.emit('data',Buffer.from('p'));await new Promise(r=>setImmediate(r));assert.match(output.text,/Custom: panel failed/);ui.dispose();assert.deepEqual(input.raw,[true,false]);
});

test('coalesced input and split escape sequences preserve key actions',async()=>{
 class Input extends EventEmitter {isTTY=true;setRawMode(){} resume(){} pause(){}}
 class Output extends EventEmitter {isTTY=true;columns=80;rows=24;text='';write(v){this.text+=v;return true}}
 const input=new Input(),output=new Output(),a=aggregate();a.add(sample(5,'passed','another'));let stopped=0;
 const ui=attachTerminal({aggregator:a,input,output,onStop:()=>stopped++});ui.refresh();input.emit('data',Buffer.from('ff'));assert.match(output.text,/Failed — by error code/);
 input.emit('data',Buffer.from('\x1b['));input.emit('data',Buffer.from('B'));input.emit('data',Buffer.from('qyn'));assert.equal(stopped,1);ui.dispose();
});


test('evidence requires selected scenario, executor and label and identifies exact redacted error groups',()=>{
 const evidence=[{scenario_id:'cart',scenario_ref:'cart',label_id:'checkout',executor:'jmeter',sample_label:'checkout',response_code:'503',response_message:'unavailable',role:'first',request:{method:'GET',url:null,body_text:null,body_bytes:0,body_availability:'known_empty'},response:{status:503,body_text:'safe',body_bytes:4,body_availability:'captured',body_encoding:'utf-8'}}];
 const state={aggregator:aggregate(),status:'running',filter:'all',selectedId:'cart',detail:true,evidence,evidenceEnabled:true};
 assert.match(renderTerminal(state,80,24),/Matching error group/);
 assert.doesNotMatch(renderTerminal({...state,filter:'passed'},80,24),/safe/);
 assert.doesNotMatch(renderTerminal({...state,evidence:[{...evidence[0],sample_label:'other'}]},80,24),/safe/);
});

test('increase-only capability is visible and rejects a decrease before dispatch',async()=>{
 class Input extends EventEmitter {isTTY=true;setRawMode(){} resume(){} pause(){}}
 class Output extends EventEmitter {isTTY=true;columns=100;rows=30;text='';write(v){this.text+=v;return true}}
 const input=new Input(),output=new Output(),sent=[];const target={actorId:'one',runId:'r',sessionId:'s',runnerId:'one',scenarioId:'cart',revision:0,observed:{vus:4},capabilities:[{kind:'concurrency',direction:'increase-only'}]};
 const ui=attachTerminal({aggregator:aggregate(),input,output,controls:{targets:()=>[target],command:async(...a)=>sent.push(a)}});ui.refresh();input.emit('data',Buffer.from('c2\ry'));await new Promise(r=>setImmediate(r));assert.match(output.text,/increase only/);assert.match(output.text,/supports increases only/);assert.equal(sent.length,0);ui.dispose();
});

test('terminal refreshes native observations before first preview and again before dispatch',async()=>{
 class Input extends EventEmitter {isTTY=true;setRawMode(){} resume(){} pause(){}}
 class Output extends EventEmitter {isTTY=true;columns=100;rows=30;text='';write(v){this.text+=v;return true}}
 const input=new Input(),output=new Output(),sent=[];let calls=0;const target={actorId:'one',runId:'r',sessionId:'s',runnerId:'one',scenarioId:'cart',revision:0,capabilities:[{kind:'concurrency',direction:'increase-only'}]};
 const controls={targets:()=>[target],refreshSnapshots:async()=>{calls++;target.observed={vus:calls===1?2:5}},command:async(...a)=>sent.push(a)};
 const ui=attachTerminal({aggregator:aggregate(),input,output,controls});ui.refresh();input.emit('data',Buffer.from('c'));await new Promise(r=>setImmediate(r));assert.equal(target.observed.vus,2);input.emit('data',Buffer.from('3\ry'));await new Promise(r=>setImmediate(r));assert.equal(calls,2);assert.equal(sent.length,0);assert.match(output.text,/supports increases only/);ui.dispose();
});

test('exchange scrolling stops at the last full page and clamps on resize',t=>{
  const input=Object.assign(new EventEmitter(),{isTTY:true,setRawMode(){},resume(){},pause(){}});
  let frame='';
  const output=Object.assign(new EventEmitter(),{isTTY:true,columns:80,rows:24,write(text){frame=text;return true;}});
  const body_text=Array.from({length:24},(_,i)=>'payload line '+i).join('\n');
  const evidence=[{scenario_id:'cart',scenario_ref:'cart',label_id:'checkout',executor:'jmeter',sample_label:'checkout',
    response_code:'503',response_message:'unavailable',role:'first',request:{method:'GET',url:'/checkout',body_text:null},
    response:{status:503,body_text,body_bytes:body_text.length,body_availability:'captured',body_encoding:'utf-8'}}];
  const ui=attachTerminal({aggregator:aggregate(),input,output,onStop(){},evidenceEnabled:true,evidence:()=>evidence});
  t.after(()=>ui.dispose());
  input.emit('data',Buffer.from('e'+']'.repeat(60)));
  assert.match(frame,/payload line 23/);
  assert.match(frame,/payload line 22/);
  input.emit('data',Buffer.from('['));
  assert.doesNotMatch(frame,/payload line 23/);
  output.columns=160;output.rows=48;output.emit('resize');
  assert.match(frame,/Response status: 503/);
  assert.match(frame,/payload line 23/);
});

test('exchange drawer marks a truncated binary body distinctly from a whole text body',()=>{
 const binaryText=Buffer.from([0xff,0xd8,0xff,0xe0]).toString('base64');
 const evidence=[{scenario_id:'cart',scenario_ref:'cart',label_id:'checkout',executor:'jmeter',sample_label:'checkout',
   response_code:'503',response_message:'unavailable',role:'first',
   request:{method:'GET',url:'/checkout',body_text:null,body_bytes:0,body_availability:'known_empty'},
   response:{status:503,body_text:binaryText,body_bytes:9999,body_availability:'captured',body_truncated:true,body_encoding:'base64'}}];
 const state={aggregator:aggregate(),status:'running',filter:'all',selectedId:'cart',detail:true,evidence,evidenceEnabled:true};
 const shown=renderTerminal(state,120,30);
 assert.match(shown,/Response body: captured · truncated · base64/);
 assert.match(shown,new RegExp(binaryText));
 const whole=renderTerminal({...state,evidence:[{...evidence[0],response:{...evidence[0].response,body_truncated:false,body_encoding:'utf-8',body_text:'try later'}}]},120,30);
 assert.match(whole,/Response body: captured$/m);
 assert.doesNotMatch(whole,/truncated/);
 assert.doesNotMatch(whole,/base64/);
});

test('detail wraps redacted labels and errors without splitting wide or combining graphemes',()=>{
  const aggregator=new ResultAggregator();
  const cluster='👩🏽‍💻界e\u0301🇯🇵';
  const scenarioRef='x'.repeat(20)+'👩🏽‍💻'+cluster.repeat(15)+' end-name';
  const message='\x1b[2J\u202e'+cluster.repeat(85)+' token=private-key end-error';
  aggregator.add({...sample(10,'failed_error_code'),scenarioRef,error:{code:'503',message}});
  const state={aggregator,status:'saved',filter:'all',detail:true};
  for (const [columns,rows] of [[60,18],[80,24],[120,32],[160,48]]) {
    const frames=[0,5,999].map(detailScroll=>renderTerminal({...state,detailScroll},columns,rows));
    for (const frame of frames) {
      assert.ok(frame.split('\n').length<=rows);
      assert.match(frame,/Selected scenario \/ /);
      assert.doesNotMatch(frame,/\x1b|\u202e|private-key/);
      for(const line of frame.split('\n')) {
        const cells=line.replaceAll('👩🏽‍💻','##').replaceAll('界','##').replaceAll('e\u0301','e').replaceAll('🇯🇵','##');
        assert.doesNotMatch(cells,/[👩🏽‍💻🇯🇵\u0301]/u);
        assert.ok([...cells].length<=columns,line);
      }
    }
    const compact=frame=>frame.split('\n').map(line=>columns>=120?line.split(' | ').at(-1):line).join('');
    assert.ok(compact(frames[0]).includes(scenarioRef));
    assert.match(compact(frames.at(-1)),/end-error \(1\)/);
    assert.ok(compact(renderTerminal({...state,detail:false,explain:true},columns,rows)).includes(scenarioRef));
  }
});

test('sensitive values are masked before detail wrapping even at a row boundary',()=>{
  const aggregator=new ResultAggregator();
  aggregator.add({...sample(10,'failed_error_code'),scenarioRef:'token=hidden-value',
    error:{code:'503',message:'x'.repeat(62)+' Authorization: Bearer private-key'}});
  for (const detail of [false,true]) {
    const frame=renderTerminal({aggregator,status:'saved',filter:'all',detail},80,24);
    assert.doesNotMatch(frame,/hidden-value|private|hidden|key/);
  }
});

test('a second Ctrl+C while the run is stopping leaves the dashboard; a bare q does not', () => {
  class Input extends EventEmitter {isTTY=true; setRawMode(){} resume(){} pause(){}}
  class Output extends EventEmitter {isTTY=true; columns=80; rows=24; write(){return true}}
  for (const key of ['\x03','q']) {
    const input=new Input(), exits=[]; let stopped=0;
    const ui=attachTerminal({aggregator:aggregate(),input:input,output:new Output(),onStop:()=>{stopped++},onExit:reason=>exits.push(reason)});
    input.emit('data',Buffer.from('\x03')); assert.equal(stopped,1); assert.deepEqual(exits,[]);
    input.emit('data',Buffer.from(key)); assert.deepEqual(exits,key==='q'?[]:['interrupt']); ui.dispose();
  }
});

test('the final virtual user reading shows even when it is later than the last sample', () => {
  const frame = renderTerminal({aggregator:aggregate(),status:'completed',filter:'all',meta:{users:2},
    users:[{atMs:1000,active:2},{atMs:2500,active:0}]},120,36);
  assert.match(frame,/VUs 0\/2/);
  assert.match(frame,/0 active/);
});

test('m shows the managed handoff commands for this project without sending anything, and only when one is offered', t=>{
  class Input extends EventEmitter {isTTY=true; setRawMode(){} resume(){} pause(){}}
  class Output extends EventEmitter {isTTY=true; columns=80; rows=24; text=''; write(v){this.text=v;return true}}
  const sent=t.mock.method(globalThis,'fetch',async()=>{throw new Error('network')});
  const input=new Input(), output=new Output();
  const ui=attachTerminal({aggregator:aggregate(),input,output,handoff:{project:"my tests/it's.yaml",results:'./out'}});
  ui.finish('completed'); assert.match(output.text,/m MaxoPerf/);
  input.emit('data',Buffer.from('m'));
  for(const needle of [/Run on MaxoPerf/,/Nothing was sent/,/cloud push 'my tests\/it'\\''s\.yaml' DEST/,/cloud upload-results \.\/out DEST/,/--authorize-load/]) assert.match(output.text,needle);
  input.emit('data',Buffer.from('m')); assert.doesNotMatch(output.text,/cloud push/);
  input.emit('data',Buffer.from('?maxoperf\r')); assert.match(output.text,/cloud push/);
  assert.equal(sent.mock.callCount(),0); ui.dispose();
  const bare=new Input(), plain=new Output();
  const other=attachTerminal({aggregator:aggregate(),input:bare,output:plain});
  other.finish('completed'); bare.emit('data',Buffer.from('m')); assert.doesNotMatch(plain.text,/MaxoPerf/); other.dispose();
});

test('sample refreshes are bounded: at most one frame per 100 ms, and a slow frame backs off to a fifth of the time', t => {
  let clock = 1000, writeCost = 0, frames = 0;
  t.mock.method(performance, 'now', () => clock);
  class Input extends EventEmitter { isTTY = true; setRawMode() {} resume() {} pause() {} }
  class Output extends EventEmitter { isTTY = true; columns = 80; rows = 24; write() { frames++; clock += writeCost; return true; } }
  const aggregator = new ResultAggregator(), output = new Output();
  const ui = attachTerminal({aggregator, input: new Input(), output, onStop() {}});
  t.after(() => ui.dispose());
  // Every call follows a new sample, so an unthrottled refresh would always repaint.
  const repaints = () => { const before = frames; aggregator.add(sample(10, 'passed')); ui.refresh(); return frames - before; };
  assert.equal(repaints(), 1);
  for (let i = 0; i < 200; i++) assert.equal(repaints(), 0);
  clock += 99; assert.equal(repaints(), 0);
  clock += 1;
  writeCost = 50;
  assert.equal(repaints(), 1);
  writeCost = 0;
  // The slow write already moved the clock 50 ms past the start of that refresh.
  clock += 199; assert.equal(repaints(), 0);
  clock += 1; assert.equal(repaints(), 1);
});

test('a saved run with failed steps counts them in the header and lists them first, all reachable by scrolling',()=>{
  const failures=Array.from({length:12},(_,i)=>({step:'Step '+i,path:'p'+i,file:'shop.yaml',line:i+1,scenario:'cart',action:'GET /',elapsedMs:1,reason:'JSON value differs',count:i+1}));
  const criteria=['failed','ok','no data'].map((status,i)=>({rule:'r'+i,position:{rule:i+1},status,actual:1,unit:'count'}));
  const run={schemaVersion:'1.0.0',project:'shop',startedAt:'',durationMs:1,criteria,failures};
  const view=(extra={})=>renderTerminal({aggregator:aggregate(),status:'saved',filter:'all',run,...extra},120,30);
  const frame=view();
  assert.match(frame,/12 failed steps · 1 of 3 criteria failed/);
  assert.match(frame,/Step 0 +shop\.yaml:1 +JSON value differs +1/);
  assert.ok(frame.indexOf('Step 0')<(frame.indexOf('503')+1||Infinity));
  const input=Object.assign(new EventEmitter(),{isTTY:true,setRawMode(){},resume(){},pause(){}});
  let written='';
  const output=Object.assign(new EventEmitter(),{isTTY:true,columns:120,rows:30,write(chunk){written=chunk;}});
  const terminal=attachTerminal({aggregator:aggregate(),run,input,output});
  terminal.finish('saved');
  for(let i=0;i<30;i++)input.emit('data',']');
  assert.match(written,/Step 11/);assert.match(written,/503/);
  assert.match(written,/\[ \] scroll/);assert.doesNotMatch(written,/\+ 0 more/);
  terminal.dispose();
  const {failures:_,...workload}=run;
  const plain=view({run:workload});
  assert.match(plain,/1 of 3 criteria failed/);assert.doesNotMatch(plain,/failed steps? ·|Step 0/);
});

test('a finished run without transactions stays open until q, and a failed one with nothing measured does not', async t => {
  class Input extends EventEmitter {isTTY=true; setRawMode(){} resume(){} pause(){}}
  class Output extends EventEmitter {isTTY=true; columns=80; rows=24; write(){return true}}
  const ci=process.env.CI;delete process.env.CI;t.after(()=>{if(ci!==undefined)process.env.CI=ci;});
  const open=(next)=>{const input=new Input(),ui=attachTerminal({aggregator:new ResultAggregator(),input,output:new Output()});ui.finish(next);return {input,ui};};
  const done=open('completed');let left=false;
  const held=done.ui.hold().then(()=>{left=true;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(left,false);
  done.input.emit('data',Buffer.from('q'));await held;done.ui.dispose();
  const failed=open('failed');await failed.ui.hold();failed.ui.dispose();
});
