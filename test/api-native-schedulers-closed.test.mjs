// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {stringify} from 'yaml';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';

const project=extra=>stringify({
  version:1,
  execution:[{executor:'http',scenario:'shop',concurrency:2,iterations:1,...extra}],
  scenarios:{shop:{steps:[{id:'home',request:{url:'https://example.test/',status:200}}]}},
});

// Only the per-user iteration model is emitted. Every other scheduling option must stop the run
// before traffic on every engine rather than be ignored or approximated.
const unsupported={
  arrivalRate:{arrivalRate:5},duration:{duration:'30s'},holdFor:{holdFor:'30s'},'ramp-up and hold':{rampUp:'5s',holdFor:'30s'},
  stages:{stages:[{duration:'10s',target:5}]},throughput:{throughput:10},shape:{shape:'spike'},
  workers:{workers:2},startAfter:{startAfter:'10s'},executorName:{type:'constant-arrival-rate'},
};

for(const engine of ['k6','locust','jmeter','gatling']){
  test(engine+' rejects scheduling options it does not emit before any request',async()=>{
    for(const [name,extra] of Object.entries(unsupported)){
      assert.throws(()=>compileNativeApi(project(extra),engine),/unsupported option|Supported here/,name);
      await assert.rejects(compilePortableApi(project(extra),engine),undefined,name);
    }
    compileNativeApi(project({rampUp:'5s'}),engine);
  });
}
