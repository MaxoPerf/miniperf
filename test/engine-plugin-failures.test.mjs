// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const cli=new URL('../dist/cli.js',import.meta.url).pathname;
const plugin=`import {writeFileSync} from 'node:fs';
writeFileSync(new URL('./imported',import.meta.url),'');
export const contributions={
  checks:{word:{check:(response,options)=>response.body.includes(options.word)||'body lacks '+options.word}},
  steps:{boom:{run(){throw Error('words of the plugin');}}},
};`;

async function run(t,step){
  const root=mkdtempSync(join(tmpdir(),'plugin-failure-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const server=createServer((request,response)=>response.end('hello'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  writeFileSync(join(root,'part.mjs'),plugin);
  writeFileSync(join(root,'load.yaml'),`version: 1
plugins: [./part.mjs]
execution:
  - scenario: buy
    iterations: 1
scenarios:
  buy:
    steps:
      - ${step.replaceAll('URL','http://127.0.0.1:'+server.address().port+'/')}
`);
  const {CI:_,...env}=process.env;
  const result=await new Promise(resolve=>execFile(process.execPath,[cli,'run','load.yaml','--trust-tools','--plain'],{cwd:root,env},
    (error,stdout,stderr)=>resolve({code:error?.code??0,stdout,stderr})));
  const results=join(root,'.miniperf','results');
  const saved=existsSync(results)?readFileSync(join(results,readdirSync(results)[0],'run-summary.json'),'utf8'):undefined;
  return {...result,imported:existsSync(join(root,'imported')),saved};
}

test('a failed plugin check names the check and its line, and the saved summary leaves its words out',async t=>{
  const {code,stdout,saved}=await run(t,'request: {url: "URL", assert: [{plugin: "part:word", with: {word: missing}}]}');
  assert.equal(code,1);
  assert.match(stdout,/Step 1 +load\.yaml:9\n.*\n +check part:word failed, got "body lacks missing"/);
  const [failure]=JSON.parse(saved).failures;
  assert.equal(failure.reason,'check part:word failed');
  assert.equal(failure.line,9);
  assert.doesNotMatch(saved,/body lacks/);
});

test('a plugin step that throws is shown under its own name',async t=>{
  const {code,stdout,saved}=await run(t,'plugin: "part:boom"');
  assert.equal(code,1);
  assert.match(stdout,/\n +part:boom after .*\n +part:boom run\(\) failed, got "words of the plugin"/);
  assert.equal(JSON.parse(saved).failures[0].action,'part:boom');
  assert.doesNotMatch(saved,/words of the plugin/);
});

test('an invalid journey stops before its plugin is loaded',async t=>{
  const {code,stderr,imported,saved}=await run(t,'request: {url: "URL", methd: GET}');
  assert.equal(code,1);
  assert.match(stderr,/Unknown key methd in request\. Did you mean method\?/);
  assert.equal(imported,false);
  assert.equal(saved,undefined);
});

test('a plugin step gives no warning about its own keys',async t=>{
  const {stderr}=await run(t,'{plugin: "part:boom", with: {a: 1}, timeout: 2s, label: Boom, id: boom, save: found}');
  assert.doesNotMatch(stderr,/Unknown key/);
});
