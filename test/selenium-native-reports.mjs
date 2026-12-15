import assert from 'node:assert/strict';
import {chmod,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// MiniPerf deletes the run directory, so wrap pytest to keep the generated script's own reports
// (pytest JUnit XML and its transaction log). POSIX shell: on Windows the plain command runs unchecked.
export async function keepNativeReports(dir,command){
  if(process.platform==='win32')return {command,assertAgrees:async()=>{}};
  const native=join(dir,'native'), wrapper=join(dir,'pytest-keep');
  await writeFile(wrapper,`#!/bin/sh
"${command}" "$@"; code=$?
for arg; do case "$arg" in --junitxml=*) cp -R "$(dirname "\${arg#--junitxml=}")" "${native}";; esac; done
exit $code
`);
  await chmod(wrapper,0o755);
  return {command:wrapper,assertAgrees:async rows=>{
    const reported=(await readFile(join(native,'transactions.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    // A failure without a response code has no saved outcome class, only the fail count.
    const outcome=row=>row.error===null?'passed':row.assertion?'failed_assertion':'failed';
    const failed=reported.some(row=>row.error!==null)?1:0;
    assert.match(await readFile(join(native,'junit.xml'),'utf8'),
      new RegExp(`<testsuite [^>]*errors="0" failures="${failed}" skipped="0" tests="1"`));
    const saved=rows.filter(row=>row.outcome==='all'&&row.label!=='COMBINED').map(row=>{
      assert.equal(row.succ+row.fail,1);
      const asserted=rows.some(other=>other.label===row.label&&other.outcome==='failed_assertion');
      return [row.label,row.fail?asserted?'failed_assertion':'failed':'passed'];
    });
    assert.deepEqual(saved.sort(),reported.map(row=>[row.label,outcome(row)]).sort());
  }};
}
