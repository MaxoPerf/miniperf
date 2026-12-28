// tier: e2e
import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile} from 'node:child_process';
import {chmod,mkdtemp,readdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {model} from './from-words-model.mjs';

const cli=resolve('dist/cli.js');
/** Runs before the model answers. */
let change;
const answers={
  'GET /health and expect 200':{steps:[{op:'add',step:{request:{method:'GET',url:'/health',status:200}}}]},
  '2 users, 2 times each':{execution:{concurrency:2,iterations:2}},
  'no failed requests':{criteria:[{subject:'fail',condition:'>',threshold:0}]},
  'something else':{steps:[{op:'add',step:{request:{method:'GET'}}}]},
};
async function project(t){
  const folder=await mkdtemp(join(tmpdir(),'mini-words-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const peer=await model(t,async({words})=>{await change?.();return answers[words];});
  const file=join(folder,'test.yaml');
  await writeFile(file,'# my test\nversion: 1\nbaseURL: '+peer.origin+'\nscenarios:\n  main:\n    steps:\n      - request: /start\n');
  return {folder,file,peer};
}

// feature: cliFlags/into cliFlags/kind
test('project write adds requests, load and criteria to a file that then passes check and run',async t=>{
  const {folder,file,peer}=await project(t);
  const run=args=>promisify(execFile)(process.execPath,[cli,...args],{cwd:folder});
  const write=(words,...more)=>run(['project','write',words,'--provider','local','--endpoint',peer.origin+'/v1','--model','fixture',...more]);
  const before=await readFile(file,'utf8');
  assert.match((await write('GET /health and expect 200')).stdout,/url: \/health/);
  assert.equal(await readFile(file,'utf8'),before);
  assert.match((await write('GET /health and expect 200','--into','test.yaml')).stdout,/\+ +url: \/health[\s\S]*Wrote test.yaml/);
  await write('2 users, 2 times each','--kind','load','--into','test.yaml');
  await write('no failed requests','--kind','criteria','--into','test.yaml');
  const written=await readFile(file,'utf8');
  assert.match(written,/^# my test/);
  assert.equal(parse(written).scenarios.main.steps.length,2);
  assert.equal(parse(written).execution[0].concurrency,2);
  await run(['check','test.yaml']);
  await run(['run','test.yaml','--plain']);
  await assert.rejects(write('something else','--into','test.yaml'),error=>/No valid steps for these words/.test(error.stderr));
  await assert.rejects(write('token=abc123secret','--into','test.yaml'),error=>/secret value/.test(error.stderr));
  await assert.rejects(write('GET /health and expect 200','--into','new.yaml'),error=>/A new file has no baseURL/.test(error.stderr));
  assert.equal(await readFile(file,'utf8'),written);
  // The line ends and the rights of the file stay.
  await writeFile(file,written.replaceAll('\n','\r\n'));await chmod(file,0o600);
  await write('no failed requests','--kind','criteria','--into','test.yaml');
  assert.equal(await readFile(file,'utf8'),written.replaceAll('\n','\r\n'));
  assert.equal((await stat(file)).mode&0o777,process.platform==='win32'?0o666:0o600);
  // What a person writes while the AI answers is not lost.
  change=()=>writeFile(file,'# edited\n'+written);
  await assert.rejects(write('GET /health and expect 200','--into','test.yaml'),error=>/changed while the AI answered/.test(error.stderr));
  change=undefined;
  assert.equal(await readFile(file,'utf8'),'# edited\n'+written);
  assert.deepEqual((await readdir(folder)).filter(name=>name!=='.miniperf'),['test.yaml']);
});

// feature: mcpTools/project_write_preview
test('an MCP client previews words and applies the returned text',async t=>{
  const {folder,file,peer}=await project(t);
  const client=new Client({name:'words',version:'1'},{capabilities:{elicitation:{}}});
  const {ElicitRequestSchema}=await import('@modelcontextprotocol/sdk/types.js');
  client.setRequestHandler(ElicitRequestSchema,async()=>({action:'accept',content:{confirm:true}}));
  await client.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp','--workspace',folder,'--allow-writes','--allow-local-run','http://127.0.0.1:9','--allow-http-ai',peer.origin,'fixture']}));
  t.after(()=>client.close());
  const call=async(name,args)=>JSON.parse((await client.callTool({name,arguments:args})).content[0].text);
  const review=await call('project_write_preview',{path:'test.yaml',words:'GET /health and expect 200'});
  assert.equal((await call('project_apply',{path:'test.yaml',content:review.content,baseDigest:review.baseDigest,previewId:review.previewId,confirmed:true})).error,undefined);
  assert.equal(parse(await readFile(file,'utf8')).scenarios.main.steps[1].request.status,200);
});
