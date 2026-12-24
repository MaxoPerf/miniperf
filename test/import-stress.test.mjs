// tier: e2e
// Block-read parity, concurrent writers, mixed-format stress and empty reports (TASK-1956 AC3, AC5, V2).
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {copyFile,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createNativeImport} from '../dist/executors/import-snapshot.js';

const root=new URL('./fixtures/import-matrix/',import.meta.url);
const {rows}=JSON.parse(await readFile(new URL('matrix.json',root),'utf8'));
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const run=promisify(execFile);

async function folder(t){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'import-stress-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
async function plan(dir,name,file,format,extra={}){
  await writeFile(join(dir,name+'.json'),JSON.stringify({settings:{'artifacts-dir':name},
    execution:[{executor:'external-results-loader','data-file':file,'data-format':format,scenario:{}}],...extra}));
  return name+'.json';
}
// Transaction and request outcome counts, without the COMBINED and all-outcome roll-ups.
async function totals(dir,name){
  const out={};
  for(const line of (await readFile(join(dir,name,'maxoperf-kpis.ldjson'),'utf8')).split('\n').filter(Boolean)){
    const kpi=JSON.parse(line);
    if(kpi.label==='COMBINED'||kpi.outcome==='all')continue;
    const key=kpi.label+' '+kpi.sample_kind+' '+kpi.outcome;
    out[key]=(out[key]??0)+kpi.count;
  }
  return out;
}
const importFile=async(dir,name,file,format)=>{
  await run(process.execPath,[cli,'-n',await plan(dir,name,file,format)],{cwd:dir,maxBuffer:1<<26});
  return totals(dir,name);
};

for(const format of ['siege-csv','apiritif-ldjson','dotnet-ndjson','molotov-json','tsung-log'])
  test(format+' over 16 MiB is read in blocks with the same outcomes as the small file',{timeout:240000},async t=>{
    const dir=await folder(t);
    const {file}=rows.find(row=>row.format===format);
    const native=await readFile(new URL(file,root),'utf8');
    if(format!=='molotov-json')assert.ok(native.endsWith('\n'));
    // Pad each record, keeping its meaning, so 16 MiB needs thousands of rows instead of hundreds of thousands.
    // Siege drops the URL query from labels; JSON ignores whitespace before the closing brace.
    const small=Buffer.from(native.replace(/\r/g,'').replace(/\n?$/,'\n').split('\n').map(line=>!line?line:format==='siege-csv'
      ?line.replace(/(HTTP\/1\.[01],[^,]+,[^,]+,[^,]+,[^,]+?)(,\d+,\d{4}-)/,(_,head,tail)=>head+(head.includes('?')?'&':'?')+'p='+'x'.repeat(6000)+tail)
      // Tsung drops the URL query too.
      :format==='tsung-log'?line.replace(/^((?:[^;]*;){5}[^;?]*)/,(_,head)=>head+'?p='+'x'.repeat(6000))
      :line.slice(0,-1)+' '.repeat(6000)+'}').join('\n'));
    const times=Math.ceil(16.1*1024*1024/small.length);
    await writeFile(join(dir,'small'),small);
    await writeFile(join(dir,'large'),Buffer.concat(Array(times).fill(small)));
    const one=await importFile(dir,'one','small',format);
    const many=await importFile(dir,'many','large',format);
    assert.ok(Object.keys(one).length);
    assert.ok((await readFile(join(dir,'large'))).length>16*1024*1024);
    assert.deepEqual(many,Object.fromEntries(Object.entries(one).map(([key,n])=>[key,n*times])));
    // A cut final record is rejected, never counted.
    await writeFile(join(dir,'cut'),Buffer.concat([...Array(times).fill(small),small.subarray(0,12)]));
    const out=spawnSync(process.execPath,[cli,'-n',await plan(dir,'broken','cut',format)],{cwd:dir,encoding:'utf8',timeout:60000});
    assert.notEqual(out.status,0,out.stdout+out.stderr);
  });

for(const [format,header] of [['jmeter-csv','timeStamp,elapsed,label,responseCode,success\n'],['k6-csv','metric_name,timestamp,metric_value,name\n'],['jmeter-xml','<?xml version="1.0"?><testResults version="1.2"></testResults>\n']])
  test(format+' with no measurement rows fails instead of importing nothing',async t=>{
    const dir=await folder(t);
    await writeFile(join(dir,'empty'),header);
    const out=spawnSync(process.execPath,[cli,'-n',await plan(dir,'out','empty',format)],{cwd:dir,encoding:'utf8',timeout:30000});
    assert.notEqual(out.status,0,out.stdout+out.stderr);
    assert.match(out.stdout+out.stderr,/no measurements/);
  });

test('a criterion on an unmeasured tier warns, and a measured tier does not',async t=>{
  const dir=await folder(t);
  const row=rows.find(item=>item.format==='vegeta-json');
  await copyFile(new URL(row.file,root),join(dir,row.file));
  const check=async(name,tier)=>{
    const config=await plan(dir,name,row.file,row.format,{reporting:[{module:'passfail',criteria:[{subject:'hits',condition:'>',threshold:0,tier}]}]});
    const out=spawnSync(process.execPath,[cli,'-n',config],{cwd:dir,encoding:'utf8',timeout:30000});
    return {status:out.status,text:out.stdout+out.stderr};
  };
  const unread=await check('unread','transaction');
  assert.equal(unread.status,0,unread.text);
  assert.match(unread.text,/transaction tier had no data[^\n]*request/);
  const read=await check('read','request');
  assert.equal(read.status,3,read.text);
  assert.doesNotMatch(read.text,/had no data/);
});

// Formats a manifest accepts whose counts are individual samples.
const stressed=['jmeter-csv','jmeter-xml','k6-json','k6-csv','gatling-text','junit-xml','trx','nunit-xml','xunit-xml',
  'playwright-json','robot-xml','newman-json','mocha-json','siege-csv','vegeta-json','locust-requests','testng-tsv','selenium-ldjson'];

test('64 workers of mixed formats total the sum of their single imports, and concurrent imports agree',{timeout:240000},async t=>{
  const dir=await folder(t);
  const expected={},shards=[];
  for(const format of stressed){
    const {file}=rows.find(row=>row.format===format);
    await copyFile(new URL(file,root),join(dir,file));
    const single=await importFile(dir,'single-'+format,file,format);
    const copies=Math.floor(64/stressed.length)+(stressed.indexOf(format)<64%stressed.length?1:0);
    for(let i=0;i<copies;i++){
      const name=i+'-'+file;
      await copyFile(new URL(file,root),join(dir,name));
      shards.push({worker:format+'-'+i,format,file:name});
    }
    for(const [key,n] of Object.entries(single))expected[key]=(expected[key]??0)+n*copies;
  }
  assert.equal(shards.length,64);
  await writeFile(join(dir,'manifest.json'),JSON.stringify({version:1,shards}));
  const [first,second,third]=await Promise.all(['a','b','c'].map(name=>importFile(dir,name,'manifest.json','manifest-v1')));
  assert.deepEqual(first,expected);
  assert.deepEqual(second,expected);
  assert.deepEqual(third,expected);
});

test('a writer appending during a manifest import fails it before anything is published',async t=>{
  const dir=await folder(t);
  const line=i=>`${1710000000000+i},25,Cart,200,true\n`;
  await writeFile(join(dir,'a.jtl'),'timeStamp,elapsed,label,responseCode,success\n'+Array.from({length:600},(_,i)=>line(i)).join(''));
  await writeFile(join(dir,'manifest.json'),JSON.stringify({version:1,shards:[{worker:'a',format:'jmeter-csv',file:'a.jtl'}]}));
  const emitted=[];
  let writes=0;
  const {createReplayReader}=await import('../dist/executors/replay.js');
  const native=createNativeImport('manifest-v1',{'data-file':'manifest.json',projectDir:dir,scenarioId:'s',
    importProgress:()=>{if(!writes++)appendFileSync(join(dir,'a.jtl'),line(600));}},{},
    (format,data,ctx)=>createReplayReader({scenarioId:'s',scenario:{},'data-file':'a.jtl','data-format':format},true).completed(data,ctx));
  await assert.rejects(async()=>{while(!await native.check({signal:new AbortController().signal,emit:async event=>emitted.push(event)}));},/changed during import/);
  assert.equal(emitted.length,0);
  assert.ok(writes);
});

// Selenium rows are numbered and TestNG ends with a marker, so a large file cannot be a repeated copy.
const pad=' '.repeat(6000),b64=text=>Buffer.from(text).toString('base64');
const numbered={
  'selenium-ldjson':{rows:n=>Array.from({length:n},(_,index)=>JSON.stringify({index,label:'Browse',start:1736257100000+index,
    end:1736257100055+index,elapsed:55,assertion:false,error:index%2?'Boom':null}).slice(0,-1)+pad+'}\n').join(''),
    // A repeated index after the first block.
    broken:text=>text+text.slice(text.lastIndexOf('\n',text.length-2)+1)},
  'testng-tsv':{rows:n=>Array.from({length:n},(_,index)=>[index%2?'failed':'passed',1705000000000+index,1,b64('observe'),
    b64('Shop.observe'),'false',index%2?b64('x'.repeat(4500)):'',''].join('\t')+'\n').join('')+'complete\n',
    broken:text=>text.slice(0,-'complete\n'.length)},
};
for(const [format,{rows:make,broken}] of Object.entries(numbered))
  test(format+' over 16 MiB is read in blocks and keeps its ordering and completion rules',{timeout:240000},async t=>{
    const dir=await folder(t);
    const text=make(6000);
    assert.ok(text.length>16*1024*1024);
    await writeFile(join(dir,'large'),text);
    const read=async file=>{
      const reader=createNativeImport(format,{scenarioId:'s','data-file':file,projectDir:dir},{},async()=>{});
      const seen={};
      const ctx={signal:new AbortController().signal,emit:async event=>{
        const key=event.sampleKind+' '+event.outcome;seen[key]=(seen[key]??0)+1;}};
      try{while(!await reader.check(ctx));}finally{await reader.shutdown();}
      return seen;
    };
    const seen=await read('large');
    assert.equal(Object.values(seen).reduce((a,b)=>a+b,0)>=6000,true);
    // Every row is one transaction, half passing; nothing is lost or repeated at a block edge.
    const transactions=Object.entries(seen).filter(([key])=>key.startsWith('transaction ')).map(([,n])=>n);
    assert.deepEqual(transactions,[3000,3000],JSON.stringify(seen));
    await writeFile(join(dir,'broken'),broken(text));
    await assert.rejects(read('broken'));
  });
