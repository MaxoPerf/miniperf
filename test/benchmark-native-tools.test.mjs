// tier: integration
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import test from 'node:test';
import {promisify} from 'node:util';
import {compare} from '../scripts/benchmark-native-tools.mjs';

const tools=process.env.MINIPERF_K6_PATH&&process.env.MINIPERF_VEGETA_PATH;

test('compare reports each tool as a share of the target and of MiniPerf',()=>{
  const row=compare({users:4,targetPerSecond:200,tools:{miniperf:{servedPerSecond:100},k6:{servedPerSecond:190},vegeta:{servedPerSecond:200}}});
  assert.equal(row.tools.miniperf.shareOfTarget,0.5);
  assert.equal(row.tools.k6.shareOfMiniperf,1.9);
  assert.equal(row.tools.vegeta.shareOfTarget,1);
});

test('compare refuses a tool without a measured rate',()=>{
  assert.throws(()=>compare({users:1,targetPerSecond:50,tools:{miniperf:{servedPerSecond:50},k6:{}}}),/k6 has no rate/);
});

test('benchmark-native-tools requires a configured tool',async()=>{
  await assert.rejects(promisify(execFile)(process.execPath,['scripts/benchmark-native-tools.mjs'],{env:{PATH:process.env.PATH}}),
    error=>/Set MINIPERF_K6_PATH and\/or MINIPERF_VEGETA_PATH/.test(error.stderr));
});

test('MiniPerf, k6 and Vegeta serve the same loopback requests',{skip:!tools,timeout:120000},async()=>{
  const {stdout}=await promisify(execFile)(process.execPath,['scripts/benchmark-native-tools.mjs'],{timeout:110000});
  const {points,versions}=JSON.parse(stdout);
  assert.ok(versions.k6&&versions.vegeta);
  assert.deepEqual(points.map(point=>point.users),[1,4,16,64]);
  for(const point of points){
    for(const name of ['miniperf','k6','vegeta']){
      const result=point.tools[name];
      assert.ok(result.servedPerSecond>0&&result.servedPerSecond<=point.targetPerSecond*1.05,name+' served '+result.servedPerSecond);
    }
    assert.ok(point.tools.k6.shareOfTarget>0.9&&point.tools.vegeta.shareOfTarget>0.9);
  }
});
