import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {JmeterXmlReader} from '../dist/executors/load/jmeter-xml.js';

const cli=resolve('dist/cli.js');
const transaction=(code,host)=>'<sample t="45" ts="1797000877461" s="false" lb="checkout" rc="'+code+'" '+
  'rm="Number of samples in transaction : 6, number of failing samples : 5" tn="Load 1-1" dt="" by="187" ng="1" na="1">'+
  '<httpSample s="true" rc="'+code+'"><java.net.URL>https://success.example/</java.net.URL></httpSample>'+
  '<httpSample s="false" rc="500"><java.net.URL>https://wrong.example/</java.net.URL></httpSample>'+
  '<httpSample s="false" rc="'+code+'" lb="https://label.example/"/>'+
  ('<httpSample s="false" rc="'+code+'"><java.net.URL>https://'+host+'/private-marker?a=1&amp;b=2</java.net.URL></httpSample>').repeat(2)+
  '<httpSample s="false" rc="'+code+'"><java.net.URL>https://other.example/</java.net.URL></httpSample></sample>';
const document='<testResults version="1.2">'+transaction('503','a.example').repeat(2)+transaction('404','b.example')+'</testResults>';

test('streamed XML keeps each matching failed direct child URL once per transaction, independently of body capture',()=>{
  for(const capture of [true,false]){
    const reader=new JmeterXmlReader(capture);
    const rows=[...document].flatMap(c=>reader.write(c)).concat(reader.write('',true));
    assert.equal(rows.length,3);
    for(const [index,row] of rows.entries()){
      assert.deepEqual(row.failedTransactionUrls,['https://'+(index===2?'b':'a')+'.example/********?a=********&b=********','https://other.example/']);
      assert.equal(row.url,undefined);
      assert.equal(row.failedEmbeddedResources,undefined);
    }
  }
});

async function report(t,config,input) {
  const dir=await mkdtemp(join(tmpdir(),'jmeter-child-urls-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  if(input)await writeFile(join(dir,'input.jtl'),input);
  const out=join(dir,'out');
  await writeFile(join(dir,'run.json'),JSON.stringify({
    settings:{artifactsDir:out,captureErrorBodies:!input},modules:{blazemeter:{generateFailedTransactions:true}},
    reporting:[{module:'blazemeter',sendData:false,sessionId:3,testId:7,signature:'local-only'}],
    execution:[config],
  }));
  await promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,env:{...process.env,HOME:dir},timeout:30000,signal:t.signal});
  const body=await readFile(join(out,'failed_transactions.json'),'utf8');
  assert.doesNotMatch(body,/private-marker|success\.example|wrong\.example|label\.example/);
  const {transactions}=JSON.parse(body);
  assert.equal(transactions.length,1);
  assert.deepEqual(transactions[0].failedEmbeddedResources,[]);
  return transactions[0].errors;
}

test('replayed transaction failures keep URL frequency scoped to the parent response code',async t=>{
  const errors=await report(t,{executor:'external-results-loader',scenario:{dataFile:'input.jtl'}},document);
  assert.equal(errors.length,2);
  for(const [code,count,host] of [['503',2,'a'],['404',1,'b']]){
    const row=errors.find(item=>item.rc===code);
    assert.equal(row.cnt,count);
    assert.deepEqual(row.urls,{['https://'+host+'.example/********?a=********&b=********']:count,'https://other.example/':count});
  }
});

test('native JMeter transaction XML reports a repeated failed child once and ignores the earlier success',
  {skip:!process.env.MINIPERF_JMETER_PATH,timeout:45000},async t=>{
    const hits=[];
    const server=createServer((req,res)=>{
      hits.push(req.url);
      res.writeHead(req.url==='/'?200:503).end('ok');
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const origin='http://127.0.0.1:'+server.address().port;
    const paths=['/','/private-marker','/private-marker'];
    const errors=await report(t,{executor:'jmeter',concurrency:1,iterations:1,scenario:{'force-parent-sample':true,
      requests:[{transaction:'checkout',do:paths.map((path,i)=>({label:'child '+i,url:origin+path}))}]}});
    assert.deepEqual(hits,paths);
    assert.equal(errors.length,1);
    assert.equal(errors[0].cnt,1);
    assert.equal(errors[0].rc,'503');
    assert.deepEqual(errors[0].urls,{[origin+'/********']:1});
  });
