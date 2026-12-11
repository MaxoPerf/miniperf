import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

test('a normal plain YAML run emits append-only results, its real verdict, and no TUI commands',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-plain-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const header='timeStamp,elapsed,label,responseCode,responseMessage,success,failureMessage';
  await writeFile(join(dir,'input.jtl'),header+'\n100000,10,cart,200,OK,true,\n100001,800,cart,503,Unavailable,false,Response was unavailable\n');
  const project={settings:{'artifacts-dir':join(dir,'results')},modules:{console:{mode:'plain'}},
    execution:[{executor:'external-results-loader','data-file':'input.jtl','scenario-id':'cart',scenario:{}}],
    reporting:[{module:'passfail',criteria:['fail>0']}]};
  await writeFile(join(dir,'run.json'),JSON.stringify(project));
  const run=spawnSync(process.execPath,[cli,'-n','run.json'],{cwd:dir,encoding:'utf8'});
  assert.equal(run.status,3,run.stderr);
  assert.match(run.stdout,/miniperf failed\. all transactions 2, known failures 1, p95 800 ms/);
  assert.doesNotMatch(run.stdout,/\x1b/);
  const filtered=spawnSync(process.execPath,[cli,'-n','run.json','--exclude-failed-transactions','-o','settings.artifacts-dir=filtered'],{cwd:dir,encoding:'utf8'});
  assert.equal(filtered.status,3,filtered.stderr);
  assert.match(filtered.stdout,/miniperf failed\. passed transactions 1, known failures 0, p95 10 ms/);
  const retained=execFileSync(process.execPath,[cli,'inspect',join(dir,'filtered'),'--plain'],{encoding:'utf8'});
  assert.match(retained,/all transactions 2, known failures 1, p95 800 ms/);
  const invalid=spawnSync(process.execPath,[cli,'-n','run.json','-o','modules.console.filter=successes','-o','settings.artifacts-dir=invalid'],{cwd:dir,encoding:'utf8'});
  assert.equal(invalid.status,1);
  assert.match(invalid.stdout,/modules\.console\.filter/);
  const saved=execFileSync(process.execPath,[cli,'inspect',join(dir,'results'),'--plain','--exclude-failed-transactions'],{encoding:'utf8'});
  assert.match(saved,/passed transactions 1, known failures 0, p95 10 ms/);
  assert.doesNotMatch(saved,/\x1b/);
});
