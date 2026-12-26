// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {outcome, missing} from './fixtures/journey-corpus.mjs';

const corpus=parse(readFileSync('test/fixtures/journey-corpus.yaml','utf8'));
// Cases the hosted compiler answers with only `go` and `pauseFor`, whose wording the plain answers do not cover.
const needsProvider=['NAV-003','NAV-005','NAV-009','NAV-010','NAV-011','NAV-012','PCT-010','I18N-002','I18N-005'];
// MiniPerf never adds a scheme, so a provider cannot complete these either.
const bareDomain=['NAV-003'];

const root=mkdtempSync(join(tmpdir(),'journey-corpus-'));
const file=join(root,'corpus.yaml');
writeFileSync(file,'scenarios: {}');
test.after(()=>rmSync(root,{recursive:true,force:true}));

test('the whole hosted corpus is mapped',()=>{
  assert.equal(corpus.length,256);
  assert.equal(new Set(corpus.map(c=>c.id)).size,256);
});

test('every case replays with its recorded classification and provider request',async t=>{
  for(const item of corpus) await t.test(item.id,async()=>{
    const calls=[];
    const result=await outcome(item,file,calls);
    // A rejection may add guidance after the recorded reason.
    if(item.rejected){assert.ok(result.rejected?.startsWith(item.rejected),JSON.stringify(result));}
    else assert.deepEqual(result,{steps:item.steps});
    assert.deepEqual(missing(item,result),item.unsupported??[]);
    for(const {step,prompt,sequence} of calls){
      const script=step.ai.action?.[0]==='scriptEval';
      // A line that reads into a named variable asks for one read.
      assert.deepEqual(sequence,script?['scriptEval']:step.save?['storeText']:undefined);
      // The provider sees the authored guidance and instruction, plus the script constraint for a block.
      assert.equal(prompt,[...(script?['Return exactly this action sequence in order: scriptEval']:[]),
        ...(step.directives??[]),step.ai.instruction].join('\n'));
    }
  });
});

test('hosted navigation and pauses have one plain answer, apart from the listed wording',async()=>{
  const gaps=[];
  for(const item of corpus){
    if(!item.hosted.every(kind=>kind==='native')||!item.actions.length||
       !item.actions.every(a=>a==='go'||a==='pauseFor')||item.rejected)continue;
    if(!item.steps.every(step=>step.native))gaps.push(item.id);
  }
  assert.deepEqual(gaps,needsProvider);
  for(const id of bareDomain)assert.ok(!corpus.find(c=>c.id===id).lines.join().includes('://'));
});
