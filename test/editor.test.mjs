// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {projectEditor,diagnoseProject,usedFlows} from '../dist/editor/project.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const cli=join(root,'dist/cli.js');
const run=(args,cwd)=>spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',timeout:60000});
const at=(text,needle,offset=0)=>{
  const index=text.indexOf(needle)+offset,head=text.slice(0,index).split('\n');
  return {line:head.length-1,character:head.at(-1).length};
};
const project=`scenarios:
  shop:
    variables:
      user: ada
    steps:
      - request:
          url: http://127.0.0.1:9/login?user=\${user}
          extract-jsonpath:
            token: $.token
      - request:
          url: http://127.0.0.1:9/cart
          headers:
            Authorization: Bearer \${token}
execution:
  - scenario: shop
    executor: http
`;

async function workspace(t,text=project){
  const directory=await mkdtemp(join(tmpdir(),'mp-editor-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'miniperf.yaml');
  await writeFile(file,text);
  return {directory,file};
}

test('packaged examples have no diagnostics and mistakes point at their line',async()=>{
  for(const name of await readdir(join(root,'examples/api/journey'))){
    if(!name.endsWith('.yaml')||name.endsWith('.lock.yaml'))continue;
    const file=join(root,'examples/api/journey',name),text=await readFile(file,'utf8');
    if(!/^scenarios:/m.test(text))continue;
    assert.deepEqual(diagnoseProject(text,file),[],name);
  }
  const file=join(root,'x.yaml');
  const unknown=project.replace('    executor: http','    executr: http');
  const [first]=diagnoseProject(unknown,file);
  assert.match(first.message,/executr/);
  assert.equal(first.range.start.line,at(unknown,'executr').line);
  const missing=project.replace('scenario: shop','scenario: nowhere');
  assert.match(diagnoseProject(missing,file)[0].message,/scenario/i);
  assert.equal(diagnoseProject('scenarios:\n  a: [',file)[0].range.start.line,1);
});

test('unmatched steps mark each unknown key, including inside control branches',()=>{
  const text=`scenarios:
  shop:
    steps:
      - if: "true"
        then:
          - id: typo
            reqest: {}
            assertTxt: {}
`;
  const found=projectEditor().diagnostics(text);
  assert.deepEqual(found.filter(item=>item.message.startsWith('Unknown key ')),['reqest','assertTxt'].map(key=>({
    message:'Unknown key '+key,range:{start:at(text,key),end:at(text,key,key.length)},
  })));
  assert.ok(found.some(item=>item.message.includes("required property 'request'")));
});

test('completion follows the cursor in half-typed documents',()=>{
  const editor=projectEditor();
  const complete=(text,flows)=>editor.completions(text.replace('|',''),at(text,'|'),flows).map(item=>item.label);
  assert.ok(complete('|').includes('scenarios'));
  const keys=complete('scenarios:\n  a:\n    steps:\n      - request:\n          url: x\n          |');
  assert.ok(keys.includes('method'));
  assert.ok(!keys.includes('url'),'keys already present are not offered');
  assert.ok(complete('scenarios:\n  a:\n    steps:\n      - |').includes('request'));
  assert.ok(complete('scenarios:\n  a:\n    steps:\n    - ai:\n        mode: |').includes('runtime'));
  assert.deepEqual(complete('scenarios:\n  a:\n    steps:\n      - use: |',['login']),['login']);
  assert.deepEqual(complete('scenarios:\n  shop:\n    steps: []\nexecution:\n  - scenario: |'),['shop']);
  assert.deepEqual(complete('scenarios:\n  a:\n    variables:\n      user: x\n    steps:\n      - go: http://x/${|'),['user']);
});

test('navigation and rename cover declarations and references, and refuse unsafe edits',()=>{
  const editor=projectEditor();
  const found=editor.references(project,at(project,'${token}',3));
  assert.deepEqual(found.map(item=>item.definition),[true,false]);
  const edits=editor.rename(project,at(project,'scenario: shop',11),'store');
  assert.deepEqual(edits.map(edit=>edit.range.start.line),[1,at(project,'scenario: shop').line]);
  assert.throws(()=>editor.rename(project,at(project,'${token}',3),'user'),/already used/);
  assert.throws(()=>editor.rename(project,at(project,'${token}',3),'a b'),/Invalid/);
  const stray=project.replace('  shop:\n','  shop:\n    instructions: [token]\n');
  assert.throws(()=>editor.rename(stray,at(stray,'${token}',3),'session'),/cannot verify/);
  assert.throws(()=>editor.rename('scenarios:\n  a:\n    steps:\n      - go: ${x}',{line:3,character:14},'y'),/not defined/);
});

const counted=step=>`scenarios:
  shop:
    variables:
      count: 1
    steps:
      ${step}
`;
const count={line:3,character:7};

for(const [name,step] of [
  ['a bare if','- if: count == 1\n        then: []'],
  ['a quoted assert','- assert: "count > 0 && count != 2"'],
  ['an expression map','- assert: {expression: count > 0}'],
  ['a script variable list','- scriptEval: {code: "1", vars: {read: [count]}}'],
])test('rename follows the variable into '+name,()=>{
  const text=counted(step);
  const edited=projectEditor().rename(text,count,'total');
  assert.equal(edited.length,1+step.match(/\bcount\b/g).length);
  assert.ok(edited.every(edit=>edit.newText==='total'));
});

test('rename leaves condition string literals alone',()=>{
  assert.equal(projectEditor().rename(counted("- assert: count != 'count'"),count,'total').length,2);
});

// integration feature: stepActions/scriptEval
for(const [name,step] of [
  ['script code','- scriptEval: {code: "use(vars.count)", vars: {read: [count]}}'],
  ['an action script','- {action: assertEval, expression: "count > 0"}'],
  ['a block condition','- assert: |\n          count > 0'],
  ['a text step','- use login with user=var:count'],
])test('rename refuses a variable read by '+name,()=>{
  assert.throws(()=>projectEditor().rename(counted(step),count,'total'),/cannot verify/);
});

for(const [name,flows] of [
  ['reads it with ${}',{item:'steps:\n  - go: http://x/${count.id}\n'}],
  ['reads it in a condition',{item:'steps:\n  - assert: count > 0\n'}],
  ['reads it through another flow',{item:'steps:\n  - use: inner\n',inner:'steps:\n  - go: http://x/${count}\n'}],
])test('rename refuses when a used flow '+name,async t=>{
  const {directory,file}=await workspace(t,counted('- use: item'));
  await mkdir(join(directory,'flows'));
  for(const [flow,content] of Object.entries(flows))await writeFile(join(directory,'flows',flow+'.yaml'),content);
  const text=counted('- use: item');
  assert.throws(()=>projectEditor().rename(text,count,'total',usedFlows(text,file)),/appears in flow/);
});

test('rename refuses an unreadable flow and accepts an unrelated one',()=>{
  const text=counted('- use: item'),editor=projectEditor();
  assert.throws(()=>editor.rename(text,count,'total'),/cannot read flow item/);
  assert.equal(editor.rename(text,count,'total',{item:'steps: []\n'}).length,1);
});

// feature: commands/check
test('check reports position and exit status for CI',async t=>{
  const {directory,file}=await workspace(t);
  const good=run(['check','--json'],directory);
  assert.equal(good.status,0,good.stderr);
  assert.equal(JSON.parse(good.stdout).valid,true);
  await writeFile(file,project.replace('executor:','executr:'));
  const bad=run(['check',file],directory);
  assert.equal(bad.status,1);
  assert.match(bad.stdout,/miniperf\.yaml:\d+:\d+\s+Unknown key executr/);
});

test('language server publishes diagnostics and answers editor requests',async t=>{
  const {directory,file}=await workspace(t);
  await mkdir(join(directory,'flows'));
  await writeFile(join(directory,'flows/login.yaml'),'steps: []\n');
  const child=spawn(process.execPath,[cli,'lsp','--stdio'],{stdio:['pipe','pipe','inherit']});
  t.after(()=>child.kill());
  const inbox=[],waiting=[];
  let buffer=Buffer.alloc(0);
  child.stdout.on('data',chunk=>{
    buffer=Buffer.concat([buffer,chunk]);
    for(;;){
      const end=buffer.indexOf('\r\n\r\n');
      if(end<0)return;
      const length=Number(/(\d+)/.exec(buffer.subarray(0,end))[1]);
      if(buffer.length<end+4+length)return;
      const message=JSON.parse(buffer.subarray(end+4,end+4+length));
      buffer=buffer.subarray(end+4+length);
      if(waiting.length)waiting.shift()(message);else inbox.push(message);
    }
  });
  const next=()=>inbox.length?Promise.resolve(inbox.shift()):new Promise(done=>waiting.push(done));
  const send=message=>{const body=JSON.stringify({jsonrpc:'2.0',...message});child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);};
  send({id:1,method:'initialize',params:{}});
  assert.equal((await next()).result.capabilities.renameProvider,true);
  const uri=pathToFileURL(file).href,text=project.replace('executor:','executr:');
  send({method:'textDocument/didOpen',params:{textDocument:{uri,text}}});
  assert.match((await next()).params.diagnostics[0].message,/executr/);
  send({method:'textDocument/didChange',params:{textDocument:{uri},contentChanges:[{text:project}]}});
  assert.deepEqual((await next()).params.diagnostics,[]);
  // A saved lock has keys a project may not have.
  const lock=uri.replace('.yaml','.lock.yaml');
  send({method:'textDocument/didOpen',params:{textDocument:{uri:lock,text:'compiler: x\n'+project}}});
  assert.deepEqual((await next()).params,{uri:lock,diagnostics:[]});
  send({id:2,method:'textDocument/definition',params:{textDocument:{uri},position:at(project,'scenario: shop',11)}});
  assert.equal((await next()).result[0].range.start.line,1);
  send({id:3,method:'textDocument/rename',params:{textDocument:{uri},position:at(project,'${token}',3),newName:'session'}});
  assert.equal((await next()).result.changes[uri].length,2);
  send({id:4,method:'textDocument/unknown',params:{textDocument:{uri},position:{line:0,character:0}}});
  assert.equal((await next()).error.code,-32601);
  send({id:5,method:'shutdown'});
  await next();
  const closed=new Promise(done=>child.on('exit',done));
  send({method:'exit'});
  assert.equal(await closed,0);
});

// feature: commands/lsp
for(const [name,text,reported] of [
  ['a misspelled steps key',project.replace('    steps:','    stpes:'),true],
  ['a half-written scenario','scenarios:\n  shop:\n    variables: {a: 1}\n',true],
  ['a legacy requests file','scenarios:\n  shop:\n    requests: [http://x]\n',false],
  ['a legacy script file','scenarios:\n  shop:\n    script: a.jmx\nexecution:\n  - scenario: shop\n',false],
  ['a flow file','steps: []\n',false],
])test('language server diagnostics for '+name,{timeout:30000},async t=>{
  const {file}=await workspace(t,text);
  const child=spawn(process.execPath,[cli,'lsp'],{stdio:['pipe','pipe','inherit']});
  t.after(()=>child.kill());
  const body=JSON.stringify({jsonrpc:'2.0',method:'textDocument/didOpen',params:{textDocument:{uri:pathToFileURL(file).href,text}}});
  child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  let output='';
  for await(const chunk of child.stdout){output+=chunk;if(output.includes('"diagnostics":')&&output.endsWith('}}'))break;}
  const {diagnostics}=JSON.parse(output.slice(output.indexOf('{'))).params;
  assert.equal(diagnostics.length>0,reported,JSON.stringify(diagnostics));
});

// feature: cliFlags/steps commands/flow
test('flow extraction keeps the expanded plan and refuses an existing flow',async t=>{
  const {directory,file}=await workspace(t);
  const preview=run(['flow','extract',file,'--scenario','shop','--steps','2','--name','cart','--json'],directory);
  assert.equal(preview.status,0,preview.stderr);
  assert.equal(await readFile(file,'utf8'),project,'preview writes nothing');
  const before=run(['plan',file,'--json'],directory);
  const written=run(['flow','extract',file,'--scenario','shop','--steps','1-2','--name','shopping','--write'],directory);
  assert.equal(written.status,0,written.stderr);
  assert.match(await readFile(file,'utf8'),/use: shopping/);
  assert.match(await readFile(join(directory,'flows/shopping.yaml'),'utf8'),/outputs:\n\s+- token/);
  const after=run(['plan',file,'--json'],directory);
  assert.equal(JSON.parse(after.stdout).scenarios[0].steps,JSON.parse(before.stdout).scenarios[0].steps);
  const again=run(['flow','extract',file,'--scenario','shop','--steps','1','--name','shopping'],directory);
  assert.equal(again.status,1);
  assert.match(again.stderr,/already exists/);
});

for(const args of [['plan','--scenario','shop'],['plan','--scenario','shop','miniperf.yaml','--explain']])
test('watch keeps option values apart from the project file: '+args.join(' '),{timeout:30000},async t=>{
  const {directory}=await workspace(t);
  const child=spawn(process.execPath,[cli,'watch',...args],{cwd:directory,stdio:['ignore','pipe','pipe']});
  t.after(()=>child.kill('SIGKILL'));
  let output='';
  child.stdout.on('data',chunk=>output+=chunk);
  child.stderr.on('data',chunk=>output+=chunk);
  for(let i=0;i<200&&!/shop · 2 steps|ENOENT/.test(output);i++)await new Promise(done=>setTimeout(done,50));
  assert.match(output,/shop · 2 steps/);
});

// feature: commands/watch cliFlags/check-free cliFlags/compile-provider cliFlags/correlate cliFlags/runtime-endpoint
for(const args of [['plan','--check-free'],['plan','--runtime-endpoint','http://127.0.0.1:9'],
  ['plan','--correlate','a.har','--compile-provider','openai'],['check','--explain'],['plan','a.yaml','b.yaml']])
test('watch refuses '+args.join(' '),async t=>{
  const {directory}=await workspace(t);
  const refused=run(['watch',...args],directory);
  assert.notEqual(refused.status,0,refused.stdout);
  assert.match(refused.stderr,/miniperf watch \[check\|plan\]/);
  assert.equal(refused.stdout,'');
});

test('watch repeats the offline check after a save and stops on interrupt',async t=>{
  const {file}=await workspace(t);
  const child=spawn(process.execPath,[cli,'watch',file],{stdio:['ignore','pipe','inherit']});
  t.after(()=>child.kill('SIGKILL'));
  let output='';
  child.stdout.on('data',chunk=>output+=chunk);
  const seen=async pattern=>{
    for(let i=0;i<200&&!pattern.test(output);i++)await new Promise(done=>setTimeout(done,50));
    assert.match(output,pattern);
  };
  await seen(/OK .*miniperf\.yaml/);
  await writeFile(file,project.replace('executor:','executr:'));
  await seen(/Unknown key executr/);
  const closed=new Promise(done=>child.on('exit',done));
  child.kill('SIGINT');
  assert.equal(await closed,0);
});

// feature: cliFlags/steps commands/flow
test('flow extraction refuses a range whose step id a flow call would rename',async t=>{
  const {directory,file}=await workspace(t);
  const text=project.replace('      - request:','      - id: first\n        request:');
  assert.notEqual(text,project);
  await writeFile(file,text);
  const refused=run(['flow','extract',file,'--scenario','shop','--steps','1','--name','cart','--write'],directory);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/step ids/);
  assert.equal(await readFile(file,'utf8'),text);
});

test('criterion completions insert valid YAML for every operator',()=>{
  const text=project+'reporting:\n  - module: passfail\n    criteria:\n      - subject: hits\n        condition: |\n        threshold: 5\n        stop: false\n';
  const options=projectEditor().completions(text.replace('|',''),at(text,'|'));
  assert.ok(options.some(item=>item.label==='"!="'));
  for(const item of options)
    assert.deepEqual(diagnoseProject(text.replace('|',item.label),join(root,'x.yaml')),[],item.label);
});
