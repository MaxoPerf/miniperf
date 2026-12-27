// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {pythonMask,redact,redactValues} from '../dist/result-profile.js';
import {secretForms} from './metric-truth-check.mjs';
import {prepareApiritif} from '../dist/executors/functional/apiritif-iterations.js';

const pytest=process.env.MINIPERF_TEST_APIRITIF_PYTEST;
const python=pytest?join(dirname(pytest),'python'):'python3';
const secrets={A:'abc123',B:'a b',C:'a/b?c=d&e',D:'p+q%20r',E:'x*y!z~(1)\'',F:'süß',G:'tok',H:'tok-long'};

// Run mask() in Python with the given environment and return what it says about each text.
function mask(env,texts){
  const run=spawnSync(python,['-I','-c',`${block}\nimport json, sys\nprint(json.dumps([mask(text) for text in json.load(sys.stdin)]))`],
    {input:JSON.stringify(texts),encoding:'utf8',env:{PATH:process.env.PATH,...env}});
  assert.equal(run.status,0,run.stderr);
  return JSON.parse(run.stdout);
}
let block='';

// feature: executors/apiritif
test('the Python mask of the generated script hides every form that redact() hides',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'apiritif-redact-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const saved=process.env.MINIPERF_RESULT_PROFILE;
  process.env.MINIPERF_RESULT_PROFILE='platform';
  t.after(()=>{if(saved===undefined)delete process.env.MINIPERF_RESULT_PROFILE;else process.env.MINIPERF_RESULT_PROFILE=saved;});
  const template=await readFile((await prepareApiritif(dir,{requests:[{url:'http://127.0.0.1:1/x'}]},1,1)).script,'utf8');
  const start=template.indexOf('# Hide the values of the variables named in MINIPERF_REDACT_ENV.\n'), end=template.indexOf('class RequestRows');
  assert.ok(start>=0&&end>start);
  block=template.slice(start,end);
  assert.ok(block.includes(pythonMask),'the template embeds the shared mask unchanged');

  const env={MINIPERF_REDACT_ENV:' A, B ,C,D,E,F,UNSET,EMPTY',...secrets,EMPTY:''};
  const values=redactValues(env).flatMap(secretForms);
  assert.ok(values.length>=10);
  const texts=[...values,'before '+values.join(' | ')+' after','nothing here',''];
  const masked=mask(env,texts);
  for(const [index,value] of values.entries())assert.equal(masked[index],'********',`form ${index}`);
  assert.equal(masked.at(-3).includes('before ')&&masked.at(-3).includes(' after'),true);
  values.forEach((value,index)=>assert.equal(masked.at(-3).includes(value),false,`form ${index} in a sentence`));
  assert.equal(masked.at(-2),'nothing here');
  assert.deepEqual(masked,texts.map(text=>redact(text,redactValues(env))));

  // The longest value is hidden as a whole.
  const nested={MINIPERF_REDACT_ENV:'G,H',G:secrets.G,H:secrets.H};
  assert.deepEqual(mask(nested,['x tok-long y','tok']),['x ******** y','********']);

  // An unset or empty list, and a list of unset names, hide nothing.
  for(const quiet of [{},{MINIPERF_REDACT_ENV:''},{MINIPERF_REDACT_ENV:'UNSET,EMPTY',EMPTY:''}])
    assert.deepEqual(mask(quiet,['abc123 tok']),['abc123 tok']);
});
