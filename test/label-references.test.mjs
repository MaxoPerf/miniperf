// tier: integration
// A request step and a transaction may name their label with references, such as "Order ${data.items.row_id}". Each
// sample carries the label with the value of its iteration: in the rows, the live samples, the step events, the criteria,
// on one core and on several, and with a browser transaction.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';

const chrome=process.env.MINIPERF_TEST_CHROME;

async function target(t) {
  const server=createServer((request,response)=>response.writeHead(200,{'content-type':'text/html'}).end('<html><body>ok</body></html>'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}

const rowsOf=count=>Array.from({length:count},(_,i)=>({row_id:String(i+1),note:'n'+(i+1)}));
const items=rows=>({items:{rows,allocation:'unique-per-iteration',exhaustion:'stop'}});

/** One run of `steps` in this process, with every sample, warning and step event it produced. */
async function run(t,{steps,rows=4,cores,concurrency=2,executor='http',reporting,secrets,settings={}}) {
  const list=Array.isArray(rows)?rows:rowsOf(rows),datasets=items(list),iterations=list.length;
  const dir=await mkdtemp(join(tmpdir(),'label-references-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const base=await target(t);
  const file=join(dir,'p.yaml');
  await writeFile(file,stringify({version:1,baseURL:base,datasets,...(reporting&&{reporting}),scenarios:{s:{steps}},
    execution:[{scenario:'s',executor,iterations,concurrency,onFailure:'next-transaction'}]}));
  const samples=[],warnings=[],events=join(dir,'events.ndjson');
  let report,error;
  try {report=await runJourney(file,{directory:join(dir,'out'),signal:t.signal,cores,frozen:true,stepEvents:events,secrets,
    sample:sample=>samples.push(sample),onWarning:warning=>warnings.push(warning),...settings});}
  catch(e){error=e;}
  const eventRows=(await readFile(events,'utf8').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const written=[];
  for(const name of await readdir(join(dir,'out')).catch(()=>[]))
    if(name.startsWith('maxoperf-kpis')&&name.endsWith('.ldjson'))
      for(const line of (await readFile(join(dir,'out',name),'utf8')).split('\n').filter(Boolean))written.push(JSON.parse(line));
  return {report,error,samples,warnings,events:eventRows,written,dir};
}

const labels=(samples,kind,field='label')=>samples.filter(sample=>sample.sampleKind===kind).map(sample=>sample[field]).sort();
const orders=['Order 1','Order 2','Order 3','Order 4'];
const order=[{transaction:'Order ${data.items.row_id}',steps:[{label:'Item ${data.items.row_id}',request:{url:'/'}}]}];

for(const cores of [1,2]) {
  test('a transaction and a request carry the value of their iteration, on '+cores+' core(s)',async t=>{
    const got=await run(t,{steps:order,cores});
    assert.equal(got.error,undefined,got.error?.message);
    assert.deepEqual(labels(got.samples,'transaction'),orders);
    assert.deepEqual(labels(got.samples,'request','stepLabel'),['Item 1','Item 2','Item 3','Item 4']);
    assert.ok(got.samples.every(sample=>!/\$\{/.test(sample.label+(sample.stepLabel??''))));
    // The rows of the result and the step events say the same.
    const rowLabels=new Set(got.written.filter(row=>row.sample_kind==='transaction').map(row=>row.label));
    for(const name of orders)assert.ok(rowLabels.has(name),name+' '+[...rowLabels]);
    assert.ok(!rowLabels.has('Order ${data.items.row_id}'));
    assert.deepEqual([...new Set(got.events.filter(event=>event.state==='passed').map(event=>event.label))].sort(),['Item 1','Item 2','Item 3','Item 4']);
    assert.ok(got.events.every(event=>!/\$\{/.test(event.label)&&!/\$\{/.test(event.transaction)));
  });

  test('a criterion names the label as written or one final label, on '+cores+' core(s)',async t=>{
    // A rule fails the run when its condition holds.
    const rule=(label,condition,threshold,subject='hits',tier='transaction')=>({subject,condition,threshold,tier,label,stop:false});
    const reporting=criteria=>[{module:'passfail',criteria}];
    const written='Order ${data.items.row_id}';
    const quiet=await run(t,{steps:order,cores,reporting:reporting([rule(written,'>',4),rule('Order 2','>',1),rule('Item 3','>',1,'hits','request'),
      rule('Item 3','>',0,'fail','request')])});
    assert.equal(quiet.error,undefined,quiet.error?.message);
    const all=await run(t,{steps:order,cores,reporting:reporting([rule(written,'>=',4)])});
    assert.match(all.error?.message??'',/Failure criterion 1/);
    const one=await run(t,{steps:order,cores,reporting:reporting([rule('Order 2','>=',1)])});
    assert.match(one.error?.message??'',/Failure criterion 1/);
    const request=await run(t,{steps:order,cores,reporting:reporting([rule('Item ${data.items.row_id}','>=',4,'hits','request')])});
    assert.match(request.error?.message??'',/Failure criterion 1/);
  });
}

test('a value that is missing at run time leaves the reference as written, and the run goes on',async t=>{
  const got=await run(t,{steps:[{transaction:'Order ${data.items.absent}',steps:[{label:'Item ${data.items.row_id}',request:{url:'/'}}]}],rows:2});
  assert.equal(got.error,undefined,got.error?.message);
  assert.deepEqual(labels(got.samples,'transaction'),['Order ${data.items.absent}','Order ${data.items.absent}']);
  assert.deepEqual(labels(got.samples,'request','stepLabel'),['Item 1','Item 2']);
  assert.ok(got.samples.every(sample=>sample.outcome==='passed'));
});

test('a label is one line without control characters and has a length limit',async t=>{
  const long='x'.repeat(500);
  const got=await run(t,{steps:[{transaction:'T ${data.items.note}',steps:[{request:{url:'/'}}]}],
    rows:[{row_id:'1',note:'a\nb\u0007c\r\nd'},{row_id:'2',note:long}],concurrency:1});
  assert.equal(got.error,undefined,got.error?.message);
  const seen=labels(got.samples,'transaction');
  assert.ok(seen.includes('T a bc d'),seen.join('|'));
  assert.ok(seen.every(label=>!/\p{Cc}/u.test(label)&&Array.from(label).length<=200),seen.join('|'));
  assert.ok(seen.some(label=>label.startsWith('T xxx')&&Array.from(label).length===200));
});

test('a value that holds a secret is masked in the label',async t=>{
  const got=await run(t,{steps:[{transaction:'Who ${data.items.note}',steps:[{request:{url:'/'}}]}],
    rows:[{row_id:'1',note:'user-s3cr3t-value-1'}],concurrency:1,secrets:{TOKEN:'s3cr3t-value'}});
  assert.equal(got.error,undefined,got.error?.message);
  const [label]=labels(got.samples,'transaction');
  assert.ok(label.includes('[redacted]')&&!label.includes('s3cr3t-value'),label);
  assert.ok(!JSON.stringify(got.written).includes('s3cr3t-value'));
});

// feature: errorCodes/invalid_label
test('a label that refers to a secret, a dataset or a name that the project never sets is refused at load',async t=>{
  const refused=async(label,pattern)=>{
    const got=await run(t,{steps:[{transaction:label,steps:[{request:{url:'/'}}]}],rows:1});
    assert.equal(got.samples.length,0,label);
    assert.match(got.error?.message??'',pattern,label);
  };
  await refused('Login ${secret.TOKEN}',/cannot hold \$\{secret\.TOKEN\}/);
  await refused('Order ${data.nope.row_id}',/dataset that the project does not declare/);
  await refused('Order ${typo}',/\$\{typo\} is not set anywhere/);
  await refused('Order ${}',/not a variable name/);
});

test('a label without references is unchanged, also with an escaped reference',async t=>{
  const got=await run(t,{steps:[{transaction:'Plain',steps:[{label:'Cost $${x}',request:{url:'/'}}]}],rows:1});
  assert.equal(got.error,undefined,got.error?.message);
  assert.deepEqual(labels(got.samples,'transaction'),['Plain']);
  assert.deepEqual(labels(got.samples,'request','stepLabel'),['Cost ${x}']);
});

for(const cores of [1,2]) {
  test('later values of a label that has too many are counted under the label as written, with one warning, on '+cores+' core(s)',
    {timeout:120000},async t=>{
    const got=await run(t,{steps:[{transaction:'Order ${data.items.row_id}',steps:[{request:{url:'/'}}]}],rows:1300,cores,concurrency:8});
    assert.equal(got.error,undefined,got.error?.message);
    const seen=new Set(labels(got.samples,'transaction'));
    assert.equal(got.samples.filter(sample=>sample.sampleKind==='transaction').length,1300);
    assert.ok(seen.has('Order ${data.items.row_id}'));
    assert.ok(seen.size<=1001,'different labels: '+seen.size);
    assert.ok(seen.size>=900,'different labels: '+seen.size);
    assert.equal(got.warnings.filter(warning=>/different values/.test(warning)).length,1,got.warnings.join('\n'));
    const rowLabels=new Set(got.written.filter(row=>row.sample_kind==='transaction'&&row.label!=='COMBINED').map(row=>row.label));
    assert.ok(rowLabels.size<=1001,'labels in the rows: '+rowLabels.size);
  });
}

test('failed-exchange capture needs fixed labels: a platform run captures anyway, a reviewed run is refused',{timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'label-capture-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const base=await target(t);
  const file=join(dir,'p.yaml'),manifestPath=join(dir,'manifest.json');
  await writeFile(file,stringify({version:1,baseURL:base,datasets:items(rowsOf(2)),scenarios:{s:{steps:order}},
    execution:[{scenario:'s',executor:'http',concurrency:1,iterations:2}]}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',scenarioRef:'s',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  const assignment={runId:'run-1',runnerId:'worker-1',manifestPath,captureErrorBodies:true};
  const warnings=[],samples=[];
  const report=await runJourney(file,{directory:join(dir,'a'),signal:t.signal,frozen:true,assignment:{...assignment,platformRun:true},
    onWarning:warning=>warnings.push(warning),sample:sample=>samples.push(sample)});
  assert.equal(report.completed,2);
  assert.equal(warnings.filter(warning=>/Failed-exchange capture is off/.test(warning)).length,0,warnings.join('\n'));
  assert.deepEqual(labels(samples,'transaction'),['Order 1','Order 2']);
  await assert.rejects(runJourney(file,{directory:join(dir,'b'),signal:t.signal,frozen:true,assignment}),/Managed capture requires HTTP request steps with stable labels/);
});

test('a browser transaction carries the value of its iteration',{timeout:120000,skip:!chrome&&'MINIPERF_TEST_CHROME is not set'},async t=>{
  const base=await target(t);
  const got=await run(t,{executor:'browser',rows:3,concurrency:1,
    steps:[{transaction:'Visit ${data.items.row_id}',steps:[{go:base+'/'}]}]});
  assert.equal(got.error,undefined,got.error?.message);
  assert.deepEqual(labels(got.samples,'transaction'),['Visit 1','Visit 2','Visit 3']);
  assert.ok(got.written.some(row=>row.label==='Visit 2'));
  assert.ok(got.events.every(event=>!/\$\{/.test(event.transaction)));
});
