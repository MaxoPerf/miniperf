// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';

// Composition fixtures (include waves, mixed YAML/JSON, list operators, typed overrides, env, aliases) with the
// execution, scenarios and provisioning the stock reference wrote at the pinned commit. Saved URL paths are masked
// by the candidate on purpose, so both sides are compared with every URL path replaced.
const cli=resolve('dist/cli.js');
const corpus=JSON.parse(await readFile(new URL('./fixtures/composition-reference.json',import.meta.url),'utf8'));
const mask=value=>JSON.parse(JSON.stringify(value).replace(/(https?:\/\/[^/"\s]+)\/[^"\s]*/g,'$1/X'));
const lint=['cli.linter.disable=false','cli.linter.lint-and-exit=true','settings.check-updates=false','settings.artifacts-dir=o'].flatMap(o=>['-o',o]);

for(const c of corpus.cases){
  test(`composition ${c.case} matches the recorded reference`,async()=>{
    const root=await mkdtemp(join(tmpdir(),'miniperf-comp-'));
    try{
      const work=join(root,'work'),home=join(root,'home');
      await mkdir(work);await mkdir(home);
      for(const [path,text] of Object.entries(c.files)){
        await mkdir(dirname(join(work,path)),{recursive:true});await writeFile(join(work,path),text);
      }
      const env={PATH:process.env.PATH,HOME:home,LANG:'C.UTF-8',TERM:'dumb'};
      const run=await promisify(execFile)(process.execPath,[cli,...c.args,...lint],{cwd:work,env,timeout:60_000}).then(
        x=>({code:0,...x}),e=>({code:e.code,stdout:e.stdout??'',stderr:e.stderr??''}));
      const log=run.stdout+run.stderr;
      assert.equal(run.code,c.exit,log);
      const {execution,scenarios,provisioning}=JSON.parse(await readFile(join(work,'o','effective.json'),'utf8'));
      assert.deepEqual(mask({execution,scenarios,provisioning}),c.effective,log);
    }finally{await rm(root,{recursive:true,force:true});}
  });
}
