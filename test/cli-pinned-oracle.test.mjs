// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {chmod,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const skip=process.platform!=='linux'&&'Needs script(1) for a controlling terminal';

// Pinned from the stock reference CLI 1.16.50 (PyPI, isolated venv and HOME) running the same plan against the same
// recording k6. Stock argv: run --out csv=<artifacts>/kpi.csv --vus 3 --iterations 6 --no-usage-report <script>.
// MiniPerf replaces the CSV output with its lossless JSON stream and adds --quiet; the load arguments are equal.
const stock=script=>({
  execution:[{executor:'k6',concurrency:3,iterations:2,scenario:'s'}],
  scenarios:{s:{script}},
  load:['--vus','3','--iterations','6'],
  exit:1,
});

const fakeK6=`#!/bin/sh
if [ "$1" = version ]; then echo "k6 v0.54.0"; exit 0; fi
printf '%s\\n' "$@" > "$ARGV_OUT"
echo child-stdout-marker; echo child-stderr-marker >&2
`;

async function files(dir) {
  return (await readdir(dir,{recursive:true,withFileTypes:true})).filter(e=>e.isFile()).map(e=>join(e.parentPath,e.name));
}

test('the packed bin matches the pinned stock plan, argv, routing, artifacts and failure orderings in a PTY and a pipe',{skip,timeout:120000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-oracle-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const install=join(dir,'install');
  await mkdir(install);
  await writeFile(join(install,'package.json'),'{"name":"consumer","version":"1.0.0","private":true}');
  const pack=cwd=>join(dir,execFileSync('npm',['pack','--silent','--ignore-scripts','--pack-destination',dir],{cwd,encoding:'utf8'}).trim());
  execFileSync('npm',['install','--prefer-offline','--ignore-scripts','--no-audit','--no-fund',pack(resolve('packages/sdk')),pack(resolve('.'))],{cwd:install});
  const bin=join(install,'node_modules','.bin','miniperf');
  const script=join(dir,'s.js'),k6=join(dir,'k6');
  await writeFile(script,'export default function(){}\n');
  await writeFile(k6,fakeK6);
  await chmod(k6,0o755);
  const oracle=stock(script);
  await writeFile(join(dir,'plan.yml'),`execution:
- {executor: k6, concurrency: 3, iterations: 2, scenario: s}
scenarios:
  s: {script: ${script}}
modules:
  k6: {path: ${k6}}
`);
  await writeFile(join(dir,'broken.yml'),'execution:\n- {scenario: nowhere}\n');

  for(const mode of ['pipe','pty']) {
    const home=join(dir,mode);
    await mkdir(home);
    const env={...process.env,HOME:home,CI:'1',NO_COLOR:'1',PATH:dir+':'+process.env.PATH,ARGV_OUT:join(home,'argv')};
    delete env.MAXOPERF_API_KEY;
    const run=(...args)=>{
      const argv=mode==='pipe'?[bin,args]:['script',['-qec',`stty cols 100 rows 30; "${bin}" ${args.map(a=>`"${a}"`).join(' ')}`,'/dev/null']];
      return spawnSync(argv[0],argv[1],{cwd:home,env,encoding:'utf8',timeout:60000});
    };
    const artifacts=join(home,'a');
    const result=run(join(dir,'plan.yml'),'-o','settings.artifacts-dir='+artifacts);
    assert.equal(result.status,oracle.exit,result.stdout+result.stderr);

    const merged=JSON.parse(await readFile(join(artifacts,'merged.json'),'utf8'));
    assert.deepEqual(merged.execution,oracle.execution,mode);
    assert.deepEqual(merged.scenarios,oracle.scenarios,mode);

    const argv=(await readFile(env.ARGV_OUT,'utf8')).trim().split('\n');
    assert.equal(argv[0],'run');
    assert.equal(argv.at(-1),script);
    assert.equal(argv[argv.indexOf('--vus')+1],oracle.load[1]);
    assert.equal(argv[argv.indexOf('--iterations')+1],oracle.load[3]);
    assert.ok(argv.includes('--no-usage-report'));
    assert.match(argv[argv.indexOf('--out')+1],/^json=/);

    // The engine's own streams are captured as artifacts, never mixed into the CLI's.
    assert.doesNotMatch(result.stdout+result.stderr,/child-std(out|err)-marker/);
    const saved=await files(artifacts);
    for(const [name,marker] of [['stdout.log','child-stdout-marker'],['stderr.log','child-stderr-marker']])
      assert.match(await readFile(saved.find(path=>path.endsWith('/'+name)),'utf8'),new RegExp(marker));
    for(const name of ['effective.json','effective.yml','merged.json','merged.yml','miniperf.log'])
      assert.ok(existsSync(join(artifacts,name)),mode+' '+name);
    // Deliberate divergence from stock, which logs to stderr: a run's log and result go to stdout.
    if(mode==='pipe') {
      assert.match(result.stdout,/INFO: Artifacts dir:/);
      assert.match(result.stdout,/ERROR: k6 completed without a native result file/);
      assert.equal(result.stderr,'');
    }

    // Failure ordering 1: an unreadable config fails before any artifacts exist.
    const missing=run(join(dir,'missing.yml'),'-o','settings.artifacts-dir='+join(home,'none'));
    assert.equal(missing.status,1,missing.stdout+missing.stderr);
    assert.equal(existsSync(join(home,'none')),false);
    // Failure ordering 2: an invalid plan fails after the configuration artifacts are written.
    const invalid=run(join(dir,'broken.yml'),'-n','-o','settings.artifacts-dir='+join(home,'bad'));
    assert.equal(invalid.status,1,invalid.stdout+invalid.stderr);
    assert.ok(existsSync(join(home,'bad','merged.json')),mode);
  }
});
