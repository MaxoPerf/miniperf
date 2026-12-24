// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'yaml';
import {recordCommand} from '../dist/journey/record.js';
import {parseProject} from '../dist/journey/project.js';
import {inferVersion} from '../dist/schemas/index.js';

const entry=(method,url,status,{req={},res={}}={})=>({
  request:{method,url,headers:[],cookies:[],...req},
  response:{status,headers:[],content:{mimeType:'application/json',text:'{}'},...res}
});
const har={log:{version:'1.2',entries:[
  entry('GET','https://shop.example.com/api/cart',0),
  entry('POST','https://shop.example.com/api/cart',201,{
    req:{headers:[{name:'Content-Type',value:'application/json'},{name:'Cookie',value:'sid=SECRET'},
      {name:'Authorization',value:'Bearer SECRET'},{name:'Host',value:'shop.example.com'},{name:'Content-Length',value:'9'}],
      postData:{mimeType:'application/json',text:'{"sku":1}'}},
    res:{headers:[{name:'content-type',value:'application/json'},{name:'Set-Cookie',value:'sid=SECRET'}],
      content:{mimeType:'application/json',text:'{"items":[]}'}}}),
  entry('GET','https://shop.example.com/old',302,{res:{headers:[{name:'Location',value:'/new'}]}}),
  entry('GET','https://shop.example.com/new',200)
]}};

async function setup(t,input=har) {
  const dir=await mkdtemp(join(process.cwd(),'.recordhar-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'in.har'),JSON.stringify(input));
  return dir;
}

// feature: scenarioKeys/recordedResponses
test('record --from rejects unknown kinds naming the valid one',async()=>{
  await assert.rejects(recordCommand(['--from','bogus','x','--output','y.yaml']),e=>/har/.test(e.message)&&/bogus/.test(e.message));
});

test('record --from har writes request steps, manifest and lock block without secrets',async t=>{
  const dir=await setup(t);
  const out=join(dir,'checkout.yaml');
  assert.equal(await recordCommand(['--from','har',join(dir,'in.har'),'--output',out]),0);
  const text=await readFile(out,'utf8');
  const project=parse(text);
  const steps=project.scenarios.recorded.steps;
  assert.deepEqual(steps.map(s=>[s.request.method,s.request.url]),[
    ['POST','https://shop.example.com/api/cart'],['GET','https://shop.example.com/new']]);
  assert.deepEqual(steps[0].request.headers,{'content-type':'application/json'});
  assert.deepEqual(steps[0].request.json,{sku:1});
  parseProject(text,out);
  assert.equal(inferVersion('journey-project',project),'1.28.0');
  const sidecar=await readFile(join(dir,'checkout.recordedResponses.json'),'utf8');
  const manifest=JSON.parse(sidecar);
  assert.equal(manifest.length,3);
  assert.deepEqual(manifest[0],{method:'POST',url:'https://shop.example.com/api/cart',status:201,
    headers:{'content-type':'application/json'},body:Buffer.from('{"items":[]}').toString('base64')});
  assert.equal(manifest[1].status,302);
  assert.deepEqual(project.scenarios.recorded.recordedResponses,
    {sha256:createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),count:3});
  assert.doesNotMatch(text+sidecar,/SECRET/);
});

test('record --from har refuses an existing output and an empty capture',async t=>{
  const dir=await setup(t,{log:{version:'1.2',entries:[entry('GET','https://a.example/x',0)]}});
  await assert.rejects(recordCommand(['--from','har',join(dir,'in.har'),'--output',join(dir,'o.yaml')]),/no completed requests/i);
  await writeFile(join(dir,'p.yaml'),'keep');
  await assert.rejects(recordCommand(['--from','har',join(dir,'in.har'),'--output',join(dir,'p.yaml')]),/exists/i);
});

test('record --from har drops content-encoding because HAR bodies are already decoded',async t=>{
  const dir=await setup(t,{log:{version:'1.2',entries:[entry('GET','https://shop.example.com/z',200,{
    res:{headers:[{name:'Content-Encoding',value:'gzip'},{name:'Content-Type',value:'text/html'}],content:{mimeType:'text/html',text:'<p>hi</p>'}}})]}});
  const out=join(dir,'z.yaml');
  assert.equal(await recordCommand(['--from','har',join(dir,'in.har'),'--output',out]),0);
  const manifest=JSON.parse(await readFile(join(dir,'z.recordedResponses.json'),'utf8'));
  assert.deepEqual(manifest[0].headers,{'content-type':'text/html'});
});
