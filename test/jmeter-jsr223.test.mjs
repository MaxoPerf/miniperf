// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {jmeterRequestTree} from '../dist/executors/jmeter-dsl.js';

const tree=scenario=>jmeterRequestTree(scenario,{});

test('JMeter keeps jsr223 scripts on the scenario, a request and a thread action',()=>{
  const xml=tree({jsr223:{'script-text':'vars.put("a", "1")'},requests:[
    {url:'http://localhost/one',jsr223:[{language:'javascript',execute:'after',parameters:'x','script-text':'two()','compile-cache':false}]},
    {action:'pause','pause-duration':0,jsr223:{execute:'before','script-text':'three()'}},
  ]});
  assert.equal(xml.match(/<JSR223PreProcessor /g).length,2);
  assert.equal(xml.match(/<JSR223PostProcessor /g).length,1);
  assert.match(xml,/scriptLanguage">groovy<[\s\S]*vars\.put\(&quot;a&quot;, &quot;1&quot;\)/);
  assert.match(xml,/scriptLanguage">javascript<.*parameters">x<.*script">two\(\)<.*cacheKey">false</);
  assert.match(xml,/<TestAction [^>]*>.*?<\/TestAction><hashTree><JSR223PreProcessor [\s\S]*three\(\)/);
});

test('JMeter rejects a jsr223 entry it cannot run',()=>{
  for(const jsr223 of [{},{'script-text':''},{'script-text':'x',execute:'around'},{'script-text':'x',unknown:1},{'script-file':'missing.groovy'},[]])
    assert.throws(()=>tree({requests:[{url:'http://localhost',jsr223}]}),/jsr223/,JSON.stringify(jsr223));
});

test('a URL that starts with a variable is left for JMeter to resolve',()=>{
  const xml=tree({requests:['${url}?param=${param}']});
  assert.match(xml,/HTTPSampler\.domain"><\/stringProp>/);
  assert.match(xml,/HTTPSampler\.path">\$\{url\}\?param=\$\{param\}</);
  assert.doesNotMatch(xml,/miniperf\.invalid/);
});
