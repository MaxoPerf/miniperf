// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {keepNativeReports} from './selenium-native-reports.mjs';

const compile=actions=>seleniumScenario({requests:[{actions}]}).transactions[0].actions;

// Reference spellings of the page dialog actions: assertDialog, answerDialog and alert.
test('generated Selenium accepts the vendor dialog actions and rejects invalid ones',()=>{
  assert.deepEqual(compile([{'assertDialog(alert)':'hi'},{'answerDialog(confirm)':'#Cancel'},{alert:'Dismiss'},
    {type:'answerDialog',param:'prompt',value:'x'}]),[
    {kind:'assertDialog',dialog:'alert',value:'hi'},{kind:'answerDialog',dialog:'confirm',value:'#Cancel'},
    {kind:'alert',accept:false},{kind:'answerDialog',dialog:'prompt',value:'x'}]);
  for(const action of [{'assertDialog(popup)':'x'},'assertDialog(alert)',{'answerDialog(alert)':'#Cancel'},
    {'answerDialog(confirm)':'yes'},{alert:'Maybe'},'alert',{'assertDialogByID(a)':'x'}])
    assert.throws(()=>compile([action]),/Selenium/,JSON.stringify(action));
});

// Vendor shorthand for the script and content actions.
test('generated Selenium accepts the vendor shorthand for script and content actions',()=>{
  assert.deepEqual(compile(['scriptEval("go()")',{scriptEval:'go()'},'assertEval("1")',{assertEval:'1'},{'storeEval(v)':'1'},{'editContentByID(a)':'x'}]),[
    {kind:'scriptEval',value:'go()'},{kind:'scriptEval',value:'go()'},{kind:'assertEval',value:'1'},{kind:'assertEval',value:'1'},
    {kind:'storeEval',variable:'v',value:'1'},{kind:'editContent',value:'x',locators:[{by:'id',selector:'a'}]}]);
  for(const action of ['scriptEval()',{'scriptEval("a")':'b'},{storeEval:'1'},{editContent:'x'},{'assertEvalByID(a)':'1'}])
    assert.throws(()=>compile([action]),/Selenium/,JSON.stringify(action));
});

const exec=promisify(execFile);
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const env=process.env;
const browsers=[
  {browser:'chrome',skip:!(env.MINIPERF_TEST_SELENIUM_PYTEST&&env.MINIPERF_TEST_CHROME&&env.MINIPERF_TEST_CHROMEDRIVER),
    settings:{chromeBinary:env.MINIPERF_TEST_CHROME,driverPath:env.MINIPERF_TEST_CHROMEDRIVER,noSandbox:'true'}},
  {browser:'firefox',skip:!(env.MINIPERF_TEST_SELENIUM_PYTEST&&env.MINIPERF_TEST_FIREFOX&&env.MINIPERF_TEST_GECKODRIVER),
    settings:{firefoxBinary:env.MINIPERF_TEST_FIREFOX,geckodriverPath:env.MINIPERF_TEST_GECKODRIVER}},
];
const page=`<title>Dialogs</title>
<button id=a onclick="alert('saved');fetch('/alerted')">a</button>
<button id=c onclick="fetch('/confirm/'+confirm('sure?'))">c</button>
<button id=p onclick="fetch('/prompt/'+prompt('name?'))">p</button>
<button id=n onclick="setTimeout(()=>alert('native'),0)">n</button><div id=e>old</div>`;
const flow=(origin,browser)=>`execution:
  - executor: selenium
    scenario: dialogs
scenarios:
  dialogs:
    browser: ${browser}
    requests:
      - label: Dialogs
        actions:
          - go(${origin}/)
          - answerDialog(alert): '#Ok'
          - clickByID(a)
          - assertDialog(alert): saved
          - answerDialog(confirm): '#Cancel'
          - clickByID(c)
          - assertDialog(confirm): sure?
          - answerDialog(prompt): "o'brien"
          - clickByID(p)
          - assertDialog(prompt): name?
          - clickByID(n)
          - pauseFor(1s)
          - alert: OK
      - label: Shorthand
        actions:
          - editContentByID(e): edited
          - storeEval(seen): document.getElementById('e').textContent
          - assertEval("document.getElementById('e').textContent === 'edited'")
          - scriptEval: fetch('/seen/\${seen}')
          - waitForByID(e, visible)
          - {type: maxoperfVar, param: {op: storeUrl, variable: here}, value: null}
          - scriptEval: fetch('/url/' + encodeURIComponent('\${here}'))
          - screenshot(dialogs.png)
          - pauseFor(300ms)
      - label: Wrong
        actions:
          - answerDialog(confirm): '#Ok'
          - clickByID(c)
          - assertDialog(confirm): different
      - label: Missing
        actions:
          - assertDialog(prompt): name?
`;

for(const {browser,skip,settings} of browsers)
  test(`${browser} answers and asserts page dialogs`,{skip:skip&&'requires pytest with Selenium, the browser and its driver',timeout:130000},async t=>{
    const visits=[];
    const server=createServer((req,res)=>{
      if(req.url==='/favicon.ico')return res.writeHead(204).end();
      visits.push(decodeURIComponent(req.url));
      res.setHeader('content-type','text/html');
      res.end(req.url==='/'?page:'ok');
    });
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    t.after(()=>new Promise(done=>server.close(done)));
    const dir=await mkdtemp(join(tmpdir(),'selenium-dialog-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const config=join(dir,'dialogs.yml'),out=join(dir,'out');
    await writeFile(config,flow('http://127.0.0.1:'+server.address().port,browser));
    const native=await keepNativeReports(dir,env.MINIPERF_TEST_SELENIUM_PYTEST);
    await exec(process.execPath,[cli,'-n',config,'-o','settings.artifacts-dir='+out,
      ...Object.entries({...settings,command:native.command,headless:'true'}).flatMap(([key,value])=>['-o',`modules.selenium.${key}=${value}`])],
      {cwd:dir,env:{...env,HOME:dir},timeout:120000}).catch(()=>{});
    const log=await readFile(join(out,'miniperf.log'),'utf8');
    const origin='http://127.0.0.1:'+server.address().port;
    assert.ok((await readdir(out,{recursive:true})).some(file=>file.endsWith('dialogs.png')),log);
    assert.deepEqual(visits,['/','/alerted','/confirm/false',"/prompt/o'brien",'/seen/edited','/url/'+origin+'/','/confirm/true'],log);
    const saved=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    await native.assertAgrees(saved);
    const rows=saved.filter(row=>row.outcome==='all'&&row.label!=='COMBINED');
    assert.deepEqual(rows.map(row=>[row.label,row.succ,row.fail]).sort(),[['Dialogs',1,0],['Missing',0,1],['Shorthand',1,0],['Wrong',0,1]],log);
  });
