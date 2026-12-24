// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {seleniumScript} from '../dist/executors/functional/selenium-runtime.js';

const exec=promisify(execFile);
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const {MINIPERF_TEST_SELENIUM_PYTEST:command, MINIPERF_TEST_CHROME:chromeBinary, MINIPERF_TEST_CHROMEDRIVER:driverPath}=process.env;
const skip=!(command&&chromeBinary&&driverPath)&&'requires Chrome, matching driver and pytest with Selenium';

test('strict native locator entries can be mixed with legacy maps without losing variables or order',()=>{
  const compile=locators=>seleniumScenario({requests:[{actions:[{type:'click',locators}]}]}).transactions[0].actions[0];
  const choices=[{by:'id',value:'${button}'},{css:'.primary'},{by:'linkText',value:'Continue'}];
  assert.deepEqual(compile(choices),{kind:'click',locators:[
    {by:'id',selector:'${button}'},{by:'css',selector:'.primary'},{by:'linktext',selector:'Continue'}
  ]});
  for(const entry of [{by:'css'},{value:'#go'},{by:'id',value:''},{by:'id',value:1},{by:1,value:'x'},
    {by:'script',value:'x'},{by:'css',value:'a',id:'b'},{id:'a',css:'b'}]) {
    assert.throws(()=>compile([{id:'ok'},entry]),/Unsupported Selenium/);
  }
});

test('generated Selenium polls all alternatives for readiness, dispatches once and preserves failed assertions',{skip,timeout:60000},async t=>{
  const events=[];
  const server=createServer((req,res)=>{
    if(req.url!=='/') {
      if(req.method==='POST')events.push(req.url);
      res.writeHead(204).end();
      return;
    }
    res.setHeader('content-type','text/html');
    res.end(`<button id="backup">Backup</button><button id="hidden" hidden>Hidden</button>
      <button id="disabled" disabled>Disabled</button><button id="chosen">Confirm</button>
      <input id="locked" readonly value="keep"><input name="actual">
      <span id="first">Incorrect</span><span id="second">Correct</span>
      <script>document.onclick=e=>{
        navigator.sendBeacon('/'+e.target.id);
        if(e.target.id==='chosen') setTimeout(()=>{
          const late=document.createElement('button');
          late.id='late';late.innerText='Ready';document.body.appendChild(late);
        },350);
      }</script>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'selenium-fallback-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'input.json'),artifacts=join(dir,'results');
  const controls=[{id:'hidden'},{id:'disabled'},{by:'id',value:'${preferred}'},{id:'backup'}];
  const displayed=[{css:'#hidden, #chosen'},{id:'missing'}];
  const wait=(param,locators)=>({type:'waitFor',locators,param,value:'700ms'});
  const requests=[
    {label:'Open',url:'http://127.0.0.1:'+server.address().port+'/'},
    {label:'Any visible',actions:[wait('visible',displayed)]},
    {label:'Any enabled',actions:[wait('clickable',controls)]},
    {label:'Click once',actions:[{type:'click',locators:controls}]},
    {label:'Late fallback',actions:[{type:'click',locators:[{id:'missing'},{id:'late'}]}]},
    {label:'Fill',actions:[
      {type:'type',locators:[{id:'locked'},{name:'actual'}],param:'typed'},
      {'assertValueByName(actual)':'typed'},{'assertValueByID(locked)':'keep'}
    ]},
    {label:'Still visible',actions:[wait('notvisible',displayed)]},
    {label:'Still clickable',actions:[wait('notclickable',displayed)]},
    {label:'Mismatch',actions:[{type:'assertText',locators:[{id:'first'},{id:'second'}],param:'Correct'}]},
    {label:'First attached',actions:[{type:'storeText',locators:[{id:'first'},{id:'second'}],param:'seen'},
      {'assertTextByID(first)':'${seen}'}]}
  ];
  await writeFile(config,JSON.stringify({settings:{'artifacts-dir':artifacts},execution:[{executor:'selenium',scenario:'controls'}],
    modules:{selenium:{command,chromeBinary,driverPath,headless:true,noSandbox:true}},
    scenarios:{controls:{browser:'Chrome',timeout:'2s',variables:{preferred:'chosen'},requests}}}));
  await assert.rejects(exec(process.execPath,[cli,'-n',config],{cwd:dir,env:{...process.env,HOME:dir},timeout:50000}),{code:1});
  const rows=(await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const failed=new Set(['Still visible','Still clickable','Mismatch']);
  const actual=rows.filter(r=>r.outcome==='all' && r.label!=='COMBINED').map(r=>[r.label,r.succ,r.fail]);
  assert.deepEqual(actual.sort(),requests.map(({label})=>[label,Number(!failed.has(label)),Number(failed.has(label))]).sort());
  assert.deepEqual(events,['/chosen','/late']);
});

test('stale readiness is retried but a stale response from a dispatched click is final',{
  skip:!command && 'requires pytest with Selenium'
},async()=>{
  // The driver can report a stale handle both before a click and after its effect.
  const source=seleniumScript(JSON.stringify('{}'))+`
attempts = []
clicks = []
class Element:
    def is_displayed(self):
        if len(attempts) == 1:
            raise StaleElementReferenceException()
        return True
    def is_enabled(self):
        return True
    def click(self):
        clicks.append(True)
        raise StaleElementReferenceException()
class Driver:
    def find_elements(self, strategy, selector):
        attempts.append(selector)
        return [Element()]
action = {'kind':'click','locators':[{'by':'id','selector':x} for x in ('first','second')]}
try:
    run_actions(Driver(), [action], {}, 1, None, {}, set())
except StaleElementReferenceException:
    pass
else:
    raise AssertionError('dispatch failure not propagated')
assert attempts == ['first','first'] and clicks == [True]
`;
  await exec(command.replace(/pytest$/,'python'),['-c',source],{timeout:10000});
});
