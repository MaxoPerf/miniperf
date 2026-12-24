// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,appendFile,rename,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GatlingEvidence} from '../dist/executors/classic/gatling-evidence.js';

test('Gatling capture keeps event boundaries across partial writes, rotation and an oversized event',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gatling-ko-rotate-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'ko.jsonl'),rows=[];
  const reader=new GatlingEvidence(dir,{scenarioId:'fixture',executor:'gatling'});
  const context={signal:new AbortController().signal,emit:event=>rows.push(event.evidence)};
  const dump=label=>JSON.stringify({timestamp:1234,formattedMessage:[
    '>'.repeat(26),'Request:',label+': KO status.find.in([200, 209], 304), found 404',
    '='.repeat(25),'Session:','internal session fixture','='.repeat(25),'HTTP request:','GET http://127.0.0.1/test','headers:',
    '\taccept: */*','='.repeat(25),'HTTP response:','version:','\tHTTP/1.1','status:','\t404 Not Found','headers:',
    '\tcontent-type: text/plain','\tcontent-length: 4','','body:','💡','<'.repeat(25)].join('\n')})+'\n';
  const event=Buffer.from(dump('one'));
  const boundary=event.indexOf(Buffer.from('💡'))+1;
  await writeFile(path,event.subarray(0,boundary));await reader.drain(context);
  assert.deepEqual(rows,[]);
  await appendFile(path,event.subarray(boundary));await reader.drain(context);
  await rename(path,join(dir,'ko.1.jsonl'));
  await writeFile(path,'x'.repeat(1024*1024+1)+'\n'+dump('two'));
  await reader.drain(context);await reader.drain(context);
  assert.deepEqual(rows.map(x=>[x.sample_label,x.response.body,x.response.status]),[['one','💡',404],['two','💡',404]]);
});
