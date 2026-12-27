// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createBuiltinService} from '../dist/services.js';

const cli=resolve('dist/cli.js');
const append='echo x >> "$MINIPERF_ARTIFACTS_DIR/count.txt"';
const count=async dir=>(await readFile(join(dir,'count.txt'),'utf8').catch(()=>'')).split('\n').filter(Boolean).length;
async function folder(t){
  const dir=await mkdtemp(join(tmpdir(),'shell-check-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
const shell=(dir,check)=>createBuiltinService('shellexec',{module:'shellexec',check},{projectDir:dir,artifactsDir:dir,explicitUserConfig:true,
  output(){},stopReason:()=>({exitCode:0})});

// feature: workloadKeys/check
test('a foreground check command runs on every poll, a background one once, and a failing one fails',async t=>{
  const context={signal:new AbortController().signal,emit:async()=>{},reportFailure(){}};
  const [foreground,background]=[await folder(t),await folder(t)];
  const polls=async(dir,check)=>{
    const service=shell(dir,check);
    for(let i=0;i<3;i++)await service.check(context);
    // A background command is still starting when the third poll returns.
    for(let i=0;i<100&&!await count(dir);i++)await new Promise(done=>setTimeout(done,50));
    await service.shutdown(context);
  };
  await polls(foreground,append);
  await polls(background,{command:append,background:true});
  assert.deepEqual([await count(foreground),await count(background)],[3,1]);
  await assert.rejects(shell(await folder(t),'exit 3').check(context),/exited 3/);
});

test('the command line runs a foreground check command again and a background one once',{timeout:120000},async t=>{
  const run=async check=>{
    const dir=await folder(t);
    await writeFile(join(dir,'data.jtl'),'timeStamp,elapsed,label,responseCode,success\n1000,25,checkout,200,true\n');
    await writeFile(join(dir,'run.yml'),JSON.stringify({settings:{'artifacts-dir':'out','check-interval':'20ms'},
      services:[{module:'shellexec',check}],execution:[{executor:'external-results-loader',delay:'1s',scenario:{'data-file':'data.jtl'}}]}));
    await new Promise(done=>execFile(process.execPath,[cli,'run.yml'],{cwd:dir,env:{...process.env,HOME:dir},timeout:60000},()=>done()));
    return count(join(dir,'out'));
  };
  const [foreground,background]=await Promise.all([run(append),run({command:append,background:true})]);
  assert.ok(foreground>1,'foreground '+foreground);
  assert.equal(background,1);
});
