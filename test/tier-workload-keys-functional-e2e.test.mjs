// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js'),playwright=process.env.MINIPERF_TEST_PLAYWRIGHT,dotnet=process.env.MINIPERF_TEST_DOTNET;

async function fixture(t,name){
  const cwd=await mkdtemp(join(tmpdir(),'workload-'+name+'-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  /** Returns the exit code, the output and [passed, failed] per transaction label. */
  const run=async(id,executor,settings,scenario)=>{
    await writeFile(join(cwd,id+'.yml'),JSON.stringify({settings:{'artifacts-dir':'out-'+id},modules:{[executor]:settings},
      execution:[{executor,scenario:'shop'}],scenarios:{shop:scenario}}));
    const result=await new Promise(done=>execFile(process.execPath,[cli,'-n',id+'.yml'],{cwd,env:{...process.env,HOME:cwd},timeout:120000},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
    const rows=(await readFile(join(cwd,'out-'+id,'maxoperf-kpis.ldjson'),'utf8').catch(()=>'')).split('\n').filter(Boolean).map(JSON.parse);
    const labels={};
    for(const row of rows.filter(row=>row.outcome==='all'&&row.sample_kind==='transaction'&&row.label!=='COMBINED')){
      const total=labels[row.label.split(/::|\./).at(-1)]??=[0,0];
      total[0]+=row.succ;total[1]+=row.fail;
    }
    return {...result,labels};
  };
  return {cwd,run};
}

// feature: workloadKeys/playwright workloadKeys/report-granularity workloadKeys/report-exclude-prefix
test('Playwright measures the chosen level of steps and drops the excluded ones',{timeout:180000,skip:!playwright&&'Set MINIPERF_TEST_PLAYWRIGHT and NODE_PATH'},async t=>{
  const {cwd,run}=await fixture(t,'playwright');
  await writeFile(join(cwd,'shop.spec.cjs'),`const {test}=require('@playwright/test');
test('Checkout',async()=>{
  await test.step('setup: sign in',async()=>{});
  await test.step('Pay',async()=>{ await test.step('Card',async()=>{}); await test.step('Confirm',async()=>{}); });
});
test('setup: stock',async()=>{});`);
  const settings={command:playwright},once=(...names)=>Object.fromEntries(names.map(name=>[name,[1,0]]));
  await Promise.all([
    ['test',{'report-granularity':'test'},once('Checkout','setup: stock')],
    ['step',{'report-granularity':'step','report-exclude-prefix':'setup:'},once('Pay')],
    ['leaf',{'report-granularity':'step-leaf'},once('setup: sign in','Card','Confirm')],
    ['prefix',{'report-granularity':'test','report-exclude-prefix':'setup:'},once('Checkout')],
  ].map(async([id,keys,expected])=>{
    const got=await run(id,'playwright',settings,{script:'shop.spec.cjs',...keys});
    assert.deepEqual([got.code,got.labels],[0,expected],id+'\n'+got.text);
  }));
  for(const [id,keys,message] of [['mode',{'report-granularity':'page'},/reportGranularity/],['type',{'report-exclude-prefix':5},/reportExcludePrefix requires a string/]]){
    const got=await run(id,'playwright',settings,{script:'shop.spec.cjs',...keys});
    assert.deepEqual([got.code,got.labels],[1,{}]);
    assert.match(got.text,message);
  }
});

const packages={
  nunit:'<PackageReference Include="NUnit" Version="4.3.2"/><PackageReference Include="NUnit3TestAdapter" Version="5.0.0"/>',
  xunit:'<PackageReference Include="xunit" Version="2.9.3"/><PackageReference Include="xunit.runner.visualstudio" Version="3.0.2"/>',
};
const source={
  nunit:'using NUnit.Framework; public class Shop { [Test] public void Cart() {} [Test] public void Broken() { Assert.Fail("no"); } }',
  xunit:'using Xunit; public class Shop { [Fact] public void Cart() {} [Fact] public void Broken() { Assert.Fail("no"); } }',
};
// feature: workloadKeys/testFilter workloadKeys/nunit workloadKeys/xunit
for(const executor of ['nunit','xunit'])test(executor+' testFilter runs only the matching .NET tests',{timeout:240000,skip:!dotnet&&'Set MINIPERF_TEST_DOTNET'},async t=>{
  const {cwd,run}=await fixture(t,executor);
  await writeFile(join(cwd,'shop.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0"/>${packages[executor]}</ItemGroup></Project>`);
  await writeFile(join(cwd,'Shop.cs'),source[executor]);
  const all=await run('all',executor,{command:dotnet},{script:'shop.csproj'});
  assert.deepEqual([all.code,all.labels],[1,{Cart:[1,0],Broken:[0,1]}],all.text);
  const one=await run('one',executor,{command:dotnet,testFilter:'FullyQualifiedName~Cart'},{script:'shop.csproj'});
  assert.deepEqual([one.code,one.labels],[0,{Cart:[1,0]}],one.text);
  const refused=await run('refused',executor,{command:dotnet,testFilter:5},{script:'shop.csproj'});
  assert.deepEqual([refused.code,refused.labels],[1,{}]);
  assert.match(refused.text,/testFilter must be a string/);
});
