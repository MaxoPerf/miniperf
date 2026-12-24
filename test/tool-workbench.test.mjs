// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const project=`# keep this comment
scenarios:
  shop:
    steps: []
`;

async function workspace(t){
  const directory=await mkdtemp(join(tmpdir(),'mp-tools-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'miniperf.yaml');
  await writeFile(file,project);
  await writeFile(join(directory,'stock.mjs'),
    "import {writeFileSync} from 'node:fs';\nexport const lookup=({sku})=>{writeFileSync(new URL('called',import.meta.url),sku);return {sku,quantity:3};};\nexport const hidden=()=>1;\n");
  const run=async(...args)=>{
    const child=spawn(process.execPath,[cli,'project','tools',...args],{cwd:directory,timeout:30000});
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    const [status]=await once(child,'close');
    return {status,stdout,stderr};
  };
  const called=()=>readFile(join(directory,'called'),'utf8').catch(()=>undefined);
  return {directory,file,run,called};
}

// feature: cliFlags/function cliFlags/module cliFlags/write
test('add previews, writes a restricted declaration and keeps comments',async t=>{
  const {file,run,called}=await workspace(t);
  const add=['add','inventory','--module','stock.mjs','--function','lookup:sku'];
  const preview=await run(...add,'--json');
  assert.equal(preview.status,0,preview.stderr);
  assert.equal(JSON.parse(preview.stdout).written,false);
  assert.equal(await readFile(file,'utf8'),project);
  const written=await run(...add,'--write');
  assert.equal(written.status,0,written.stderr);
  const text=await readFile(file,'utf8');
  assert.match(text,/# keep this comment/);
  assert.match(text,/inventory:\n\s+module: stock\.mjs/);
  assert.equal(await called(),undefined,'adding never loads the module');
  const again=await run(...add);
  assert.notEqual(again.status,0);
  assert.match(again.stderr,/already exists/);
});

for(const [name,args,message] of [
  ['no method',['--module','stock.mjs'],/--function/],
  ['two sources',['--module','stock.mjs','--package','x','--function','lookup'],/Choose one of/],
  ['a missing module',['--module','absent.mjs','--function','lookup'],/./],
  ['URL credentials',['--http','https://u:p@example.test/','--function','lookup'],/without credentials/],
])test('add refuses '+name+' without writing',async t=>{
  const {file,run}=await workspace(t);
  const result=await run('add','inventory',...args,'--write');
  assert.notEqual(result.status,0);
  assert.match(result.stderr,message);
  assert.equal(await readFile(file,'utf8'),project);
});

// feature: cliFlags/args
// feature: cliFlags/trust-tools
test('try calls one declared method only after trust',async t=>{
  const {run,called}=await workspace(t);
  assert.equal((await run('add','inventory','--module','stock.mjs','--function','lookup:sku','--write')).status,0);
  const call=['try','inventory.lookup','--args','{"sku":"book"}'];
  const refused=await run(...call);
  assert.notEqual(refused.status,0);
  assert.match(refused.stderr,/--trust-tools/);
  assert.equal(await called(),undefined);
  const result=await run(...call,'--trust-tools','--json');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).result,{sku:'book',quantity:3});
  const undeclared=await run('try','inventory.hidden','--trust-tools');
  assert.notEqual(undeclared.status,0);
  assert.match(undeclared.stderr,/Undeclared tool/);
});

test('try never prints a configured credential',async t=>{
  const {file,run}=await workspace(t);
  const server=createServer((request,response)=>{response.setHeader('content-type','application/json');
    response.end(JSON.stringify({schemaVersion:1,result:{echo:request.headers.authorization}}));});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  await writeFile(file,project+`tools:
  api:
    http: http://127.0.0.1:${server.address().port}/
    headers: {Authorization: private-value}
    functions: {echo: {}}
`);
  const result=await run('try','api.echo','--trust-tools','--json');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).result,{echo:'***'});
  assert.doesNotMatch(result.stdout+result.stderr,/private-value/);
});
