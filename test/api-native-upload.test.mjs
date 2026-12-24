// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {project,runK6,serve,skipK6} from './api-intent-fixture.mjs';

const content='first line\nsecond line é\n';
const upload=(extra='')=>`      - id: send
        request: {url: 'BASE/upload', method: POST, status: 201, upload: {field: report, filename: report.txt, contentType: text/plain, content: ${JSON.stringify(content)}}${extra}}
`;

test('upload is a validated multipart part',()=>{
  const plan=apiNativePlan(project(upload(),'http://127.0.0.1:1'));
  assert.deepEqual(plan.steps[0].upload,{field:'report',filename:'report.txt',contentType:'text/plain',content});
  for(const [yaml,pattern] of [
    [upload().replace('POST','GET'),/requires POST, PUT or PATCH/],
    [upload(', body: x'),/without body, json or a content-type/],
    [upload().replace('field: report','field: password'),/requires a public field/],
    [upload().replace('filename: report.txt','filename: ../x'),/requires a public field/],
    [upload().replace(JSON.stringify(content),'""'),/requires a public field/],
  ])assert.throws(()=>apiNativePlan(project(yaml,'http://127.0.0.1:1')),pattern);
});

test('k6 uploads the exact bytes as multipart and the server verifies the checksum',{skip:skipK6,timeout:90000},async t=>{
  const seen=[];
  const {base,log}=await serve(t,(req,res,body)=>{
    const text=body.toString('utf8');
    const part=/filename="([^"]+)"\r\nContent-Type: ([^\r]+)\r\n\r\n([\s\S]*?)\r\n--/.exec(text);
    seen.push({type:req.headers['content-type'].split(';')[0],name:part?.[1],mime:part?.[2],sum:part&&createHash('sha256').update(part[3]).digest('hex')});
    res.writeHead(201).end('{}');
  });
  const {files}=compileNativeApi(project(upload(),base),'k6');
  const result=await runK6(t,files);
  assert.equal(result.code,0,result.stderr);
  assert.deepEqual(log,[['POST','/upload',201]]);
  assert.deepEqual(seen,[{type:'multipart/form-data',name:'report.txt',mime:'text/plain',sum:createHash('sha256').update(content).digest('hex')}]);
});
