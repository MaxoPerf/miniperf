import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter, dirname, join, resolve} from 'node:path';
import {promisify} from 'node:util';

const java=process.env.MINIPERF_TEST_JAVA;
const jar=process.env.MINIPERF_TEST_JUNIT_JAR;
test('the published JUnit source and YAML run the selected method twice', {
  timeout:60000, skip:!(java && jar) && 'Set MINIPERF_TEST_JAVA and MINIPERF_TEST_JUNIT_JAR',
},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'junit-docs-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const article=JSON.parse(await readFile('site/ref/executors.json','utf8')).junit;
  await mkdir(join(cwd,'tools'));
  await copyFile(jar,join(cwd,'tools/junit.jar'));
  for(const [language,file] of [['java','BookTest.java'],['yaml','books.yaml']]){
    const block=article.split('```'+language+'\n')[1]?.split('```')[0];
    assert.ok(block,language);
    await writeFile(join(cwd,file),block);
  }
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'books.yaml'],{
    cwd, signal:t.signal, env:{...process.env,PATH:dirname(java)+delimiter+process.env.PATH},
  });
  assert.match(stdout+stderr,/BookTest::checkout\(\)\s*\| OK/);
  assert.match(stdout+stderr,/Completed · 2 samples/);
});

// Checked by the plan experiment.
