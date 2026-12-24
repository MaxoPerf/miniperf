// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {resolve} from 'node:path';

const cli=resolve('dist/cli.js');
const run=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{timeout:30000,env:{...process.env,MAXOPERF_API_KEY:'',MAXOPERF_TOKEN:''}});
const guide=await readFile(resolve('docs/maxoperf-walkthrough.md'),'utf8');
const lines=[...guide.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap(m=>m[1].split('\n')).filter(l=>l.startsWith('miniperf '));

test('the offline steps of the guide run against the sample without a network',async()=>{
  const offline=lines.filter(l=>/^miniperf (check|plan|project pack) /.test(l));
  assert.equal(offline.length,3);
  for(const line of offline){
    const {stdout}=await run(...line.split(' ').slice(1));
    assert.ok(stdout.length>0,line);
  }
  assert.match((await run('plan','examples/integrations/maxoperf-walkthrough/miniperf.yaml')).stdout,/GET/);
  // The sample carries a secret reference, never a value.
  assert.match(await readFile('examples/integrations/maxoperf-walkthrough/miniperf.yaml','utf8'),/\$\{secret\.SHOP_API_KEY\}/);
});

test('every hosted command in the guide names a real cloud subcommand and flag',async()=>{
  const {stdout}=await run('cloud','--help');
  const hosted=lines.filter(l=>l.startsWith('miniperf cloud '));
  assert.ok(hosted.length>=14);
  for(const line of hosted){
    const [,, sub]=line.split(' ');
    assert.match(stdout,new RegExp('miniperf cloud (?:[a-z|-]*\\|)?'+sub+'\\b'),line);
    for(const flag of line.match(/--[a-z][a-z-]*/g)??[]){
      if(['--origin','--account','--project','--name','--token-env'].includes(flag)) continue;
      assert.ok(stdout.includes(flag),line+' uses unknown '+flag);
    }
  }
});
