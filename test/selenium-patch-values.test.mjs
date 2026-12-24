// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {seleniumScript} from '../dist/executors/functional/selenium-runtime.js';
import {execFileSync} from 'node:child_process';
const action=(type,param,value=null,others={})=>({type,param,value,...others});
const compile=(actions,opts={})=>seleniumScenario({...opts,requests:[{label:'case',actions}]});
// feature: stepActions/editContent stepActions/storeUrl
test('reviewed generated Selenium actions retain late data and reject malformed assertions and variable operations',()=>{
  const secret='${MAXOPERF_RUNTIME__QUALIFICATION}';
  const actions=[action('assertEval','${quantity} > 2'),action('storeEval','size',"'x'.length"),
    action('editContent','value: ${text}',null,{locators:[{id:'display'}]}),action('openWindow','${address}'),
    action('maxoperfVar',{op:'storeUrl',variable:'location'}),action('maxoperfVar',{op:'reset',names:['text']}),
    action('maxoperfRuntimeAi','read_heading')];
  const result=compile(actions,{variables:{text:secret,quantity:' 3 ',address:'http://127.0.0.1:8000/'},'maxoperf-start-variable-names':['text']});
  assert.equal(result.variables.text,secret);assert.equal(result.transactions[0].actions.length,7);
  for(const invalid of [action('maxoperfRuntimeAi','read step'),{type:'maxoperfRuntimeAi',param:'x'},action('maxoperfVar',{op:'reset',names:'x'}),action('maxoperfVar',{op:'unknown'})])
    assert.throws(()=>compile([invalid]));
  assert.throws(()=>compile([],{variables:{a:'${another}'}}));
  assert.equal(compile([action('go','http://127.0.0.1/')]).transactions[0].actions[0].kind,'go');
  assert.throws(()=>seleniumScenario({requests:[{actions:[action('scriptEval','window.flag = 1')]}]},'maxoperfRuntimeAi'));
  assert.throws(()=>seleniumScenario({requests:[{actions:[action('openWindow','http://127.0.0.1/')]}]},'maxoperfRuntimeAi'));
});
test('the same generated browser module resolves rotated runtime values and independently encodes JS and HTML substitutions',{skip:!process.env.MINIPERF_TEST_SELENIUM_PYTEST},()=>{
  const script=seleniumScript(JSON.stringify('{}'));
  const check=script+"\n"+[
    "name='MAXOPERF_RUNTIME__QUALIFICATION'",
    "ref=chr(36)+'{'+name+'}'",
    "for value in ['first sample','second sample']:",
    "    os.environ[name]=value; assert resolve_variables(ref,{})==value",
    "del os.environ[name]",
    "try: resolve_variables(ref,{}); raise AssertionError('missing variable unexpectedly accepted')",
    "except KeyError as error: assert name in str(error)",
    "assert js_value(' 3 ')== ' 3 '",
    "assert js_value(chr(39)+chr(0x1f642))==r'\\u0027\\ud83d\\ude42'",
    "assert html_value('<é>')=='&#x3c;&#xe9;&#x3e;'",
  ].join('\n');
  execFileSync(process.env.MINIPERF_TEST_SELENIUM_PYTEST.replace(/pytest$/,'python'),['-c',check],{timeout:45000});
});
