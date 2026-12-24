// tier: integration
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
