// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyRuntimeParity} from '../scripts/ci/runtime-parity.mjs';

test('consumer and worker must agree on every first-party file and runtime manifest', t=>{
  const root=mkdtempSync(join(tmpdir(),'parity-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cli=join(root,'global/@maxoperf/miniperf');
  const worker=join(root,'worker/@maxoperf/miniperf');
  const embedded=join(cli,'node_modules/@maxoperf/miniperf-sdk');
  const standalone=join(worker,'node_modules/@maxoperf/miniperf-sdk');
  const pkg={name:'@maxoperf/miniperf',version:'1.0.0',dependencies:{'@maxoperf/miniperf-sdk':'1.0.0'}};
  const metadata={bundleDependencies:['@maxoperf/miniperf-sdk'],publishConfig:{access:'public',registry:'https://registry.npmjs.org/'}};
  const manifest=(dir,data)=>writeFileSync(join(dir,'package.json'),JSON.stringify(data));
  for(const dir of [cli,worker,embedded,standalone]){
    mkdirSync(join(dir,'dist'),{recursive:true});
    writeFileSync(join(dir,'dist/index.js'),'ok');
  }
  for(const dir of [embedded,standalone]) manifest(dir,{name:'@maxoperf/miniperf-sdk',version:'1.0.0'});
  manifest(worker,{...pkg,...metadata});
  manifest(cli,{...pkg,...metadata});
  const check=()=>verifyRuntimeParity(cli,worker);
  assert.match(check().sdk,/^[a-f0-9]{64}$/);
  writeFileSync(join(embedded,'dist/index.js'),'bad');
  assert.throws(check,/SDK.*dist\/index.js/);
  writeFileSync(join(embedded,'dist/index.js'),'ok');
  manifest(cli,{...pkg,...metadata,exports:{'.':'./bad.js'}});
  assert.throws(check,/CLI.*package.json/);
  manifest(cli,{...pkg,...metadata});
  writeFileSync(join(worker,'extra'),'bad');
  assert.throws(check,/CLI.*extra/);
  rmSync(join(worker,'extra'));
  rmSync(join(cli,'dist/index.js'));
  assert.throws(check,/CLI.*dist\/index.js/);
});
