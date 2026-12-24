// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {history,markdown,packageReadme,legacy,planRelease} from '../scripts/ci/release-notes.mjs';

const commit=(n,title,tag='')=>({sha:String(n).padStart(40,'0'),subject:title,tag,date:'2026-12-21'});
const changes=[commit(15,'feat: Run a journey (#15)','0.1.4'),commit(16,'docs: Use the new example (#16)'),commit(17,'fix: Keep the old URL (#17)','0.1.6')];
test('history follows shipped versions across skipped patches and keeps unshipped changes out',()=>{
  const [last,first]=history([...changes,commit(18,'Not released (#18)')]);
  assert.equal(first.version,'0.1.4');
  assert.equal(last.previous,'0.1.4');
  assert.deepEqual(last.changes.map(c=>c.pr),[16,17]);
  assert.deepEqual(last.changes.map(c=>c.group),['Documentation','Fixes']);
  assert.match(markdown(last),/compare\/v0.1.4\.\.\.v0.1.6/);
  assert.doesNotMatch(markdown(last),/Not released|Run a journey/);
  const old=legacy.flatMap(r=>r.changes.flatMap(c=>c.prs??[]));
  assert.deepEqual(old.sort((a,b)=>a-b),Array.from({length:12},(_,i)=>i+1));
});
test('npm and GitHub share one set of notes and preserve the README recording',()=>{
  const rows=history(changes);
  const input='Heading\n\n<!-- release-notes -->\n\n![Demo](demo.gif)';
  const output=packageReadme(input,rows);
  assert.ok(output.includes(markdown(rows[0])));
  assert.ok(output.includes('demo.gif'));
  assert.ok(output.includes('v0.1.0'));
  assert.throws(()=>packageReadme('missing marker',rows));
  const [danger]=history([commit(23,'<script> [click](javascript:bad) @everyone (#23)','0.1.7')]);
  assert.doesNotMatch(markdown(danger),/<script>|\[click\]\(|@everyone/);
});
test('GitHub retries never move a mismatched tag or promote a late build',()=>{
  const [row]=history(changes);
  assert.equal(planRelease(row,null,null,'0.1.7'),'historical');
  assert.equal(planRelease(row,null,null,row.version),'latest');
  assert.equal(planRelease(row,row.sha,{body:markdown(row),draft:false},row.version),'skip');
  assert.throws(()=>planRelease(row,'f'.repeat(40),null,row.version));
  assert.throws(()=>planRelease(row,row.sha,{body:'other'},row.version));
});
test('only verified public releases can write GitHub Releases and refresh Pages',()=>{
  const workflow=file=>parse(readFileSync('.github/workflows/'+file+'.yml','utf8'));
  const {jobs}=workflow('cli-publish');
  assert.deepEqual(jobs.github.needs,['qualify','verify']);
  assert.match(jobs.github.if,/event_name == 'push'/);
  assert.deepEqual(jobs.github.permissions,{contents:'write'});
  assert.equal(jobs.site.needs,'github');
  assert.equal(jobs.site.uses,'./.github/workflows/site.yml');
  assert.ok(workflow('site').on.workflow_call);
  for(const job of [jobs.qualify,jobs.reproduce,workflow('cli-verify').jobs.verify,workflow('image-publish').jobs.qualify]){
    const i=job.steps.findIndex(s=>s.run?.includes('release-notes.mjs prepare'));
    assert.ok(i>=0&&i<job.steps.findIndex(s=>s.run==='npm run pack:cli'));
  }
});
