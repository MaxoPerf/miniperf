// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {workloadKeys} from '../dist/workload-keys.js';
import {keepNativeReports} from './selenium-native-reports.mjs';

const action=param=>({type:'maxoperfVar',param,value:null});
const storage={op:'storeStorage',area:'local',key:"book's code",variable:'sku'};
const cookie={op:'storeCookie',cookie:'cart',variable:'token'};
const attribute={op:'storeAttribute',attribute:'href',variable:'target',locators:[{id:'missing'},{css:'${link}'}]};
const setCookie={op:'setCookie',cookie:'saved',value:'${sku}'};
const compile=(actions,options={})=>seleniumScenario({requests:[{actions}],...options});

test('generated Selenium validates the exact variable operation before launch',()=>{
  const actions=[storage,cookie,setCookie,attribute].map(action);
  assert.deepEqual(compile(actions).transactions[0].actions.map(a=>a.kind),
    ['storeStorage','storeCookie','setCookie','storeAttribute']);
  for (const param of [
    {...storage,area:'other'},{...storage,key:''},{...storage,key:'${name}'},{...storage,variable:'not valid'},
    {...cookie,cookie:'cookie;'},{...cookie,cookie:'${cart}'},{...setCookie,value:123},
    {...attribute,attribute:'invalid name'},{...attribute,locators:[]},{...attribute,locators:[{css:'a',id:'b'}]},
    ...[storage,cookie,setCookie,attribute].map(p=>({...p,extra:true})),
  ]) assert.throws(()=>compile([action(param)]),/Selenium/);
  assert.throws(()=>compile([{...action(attribute),value:42}]),/Selenium/);
  for (const options of [{'maxoperf-auto-wait':-1},{'maxoperf-auto-wait':false},
    {'maxoperf-sensitive-variables':'sku'},{'maxoperf-sensitive-variables':['bad name']}])
    assert.throws(()=>compile([],options));
});

test('Selenium variable policy recognizes both key styles and rejects ambiguous profiles',()=>{
  const options={'maxoperf-auto-wait':2,'maxoperf-sensitive-variables':['sku']};
  const normalize=profile=>workloadKeys({scenarios:{shop:profile}}).scenarios.shop;
  assert.deepEqual(normalize(options),options);
  assert.deepEqual(normalize({maxoperfAutoWait:2,maxoperfSensitiveVariables:['sku']}),options);
  for (const option of [{maxoperfAutoWait:2},{maxoperfSensitiveVariables:['sku']}])
    assert.throws(()=>normalize({...options,...option}),/Choose either/);
});

const exec=promisify(execFile);
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const {MINIPERF_TEST_SELENIUM_PYTEST:command,MINIPERF_TEST_CHROME:chromeBinary,MINIPERF_TEST_CHROMEDRIVER:driverPath}=process.env;
const {MINIPERF_TEST_FIREFOX:firefoxBinary,MINIPERF_TEST_GECKODRIVER:geckodriverPath}=process.env;
const browsers=[
  {browser:'chrome',skip:!(command&&chromeBinary&&driverPath),settings:{chromeBinary,driverPath,noSandbox:true}},
  {browser:'firefox',skip:!(command&&firefoxBinary&&geckodriverPath),settings:{firefoxBinary,geckodriverPath}},
];

// feature: workloadKeys/maxoperf-auto-wait workloadKeys/maxoperf-sensitive-variables workloadKeys/maxoperf-start-variable-names
for(const {browser,skip,settings} of browsers)
test(`${browser}: Selenium captures browser values, masks derived labels, and resets start and working variables`,
  {skip:skip&&'requires pytest with Selenium, the browser and its driver',timeout:120000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'selenium-variables-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const visits=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    visits.push(req.url);
    if(req.url!=='/')return res.writeHead(404).end('private-response');
    res.setHeader('content-type','text/html');
    res.setHeader('set-cookie','cart=private-cart; HttpOnly; Path=/');
    res.end(`<a id="open" href="/checkout" data-id="">Book</a>
      <span id="first">Waiting</span><span id="other">Ready</span>
      <button disabled id="pay">Pay</button>
      <script>
      localStorage.setItem("book's code","private-book");
      sessionStorage.setItem("book's code","private-session");
      const button = document.querySelector('#pay');
      setTimeout(()=>button.disabled=false, 500);
      button.onclick=()=>{
        navigator.sendBeacon('/paid');
        setTimeout(()=>{
          const updated = document.createElement('span');
          updated.id='first';updated.textContent='Ready';
          document.getElementById('first').replaceWith(updated);
        },350);
      };
      </script>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const requests=[
    {label:'Capture',url:origin+'/',actions:[
      {type:'click',locators:[{id:'pay'}]},
      {type:'assertText',param:'Ready',locators:[{id:'first'}]},
      action(storage), action({...storage,area:'session',variable:'session'}),
      action(cookie),action(setCookie),action({...cookie,cookie:'saved',variable:'copy'}),
      action(attribute),action({...attribute,attribute:'data-id',variable:'empty'}),
      {type:'storeString',param:'derived',value:'ref-${token}'},
      {type:'go',param:'${target}?item=${sku}&copy=${copy}&session=${session}&cart=${token}&empty=${empty}'},
    ]},
    {label:'Read ${derived}',actions:[
      action({op:'reset',names:['sku','session','row']}),
      {type:'go',param:origin+'/start/${sku}/${row}'},
    ]},
    {label:'Reset removed capture',actions:[{type:'go',param:origin+'/unexpected/${session}'}]},
    {label:'Missing cookie',actions:[action({...cookie,cookie:'missing'})]},
    {label:'Missing key',actions:[action({...storage,key:'missing'})]},
    {label:'Missing attribute',url:origin+'/',actions:[action({...attribute,attribute:'data-missing'})]},
    {label:'No assertion fallback',actions:[{type:'assertText',param:'Ready',locators:[{id:'first'},{id:'other'}]}]},
  ];
  const artifacts=join(dir,'results');
  await writeFile(join(dir,'rows.csv'),'row\nA\n');
  const native=await keepNativeReports(dir,command);
  await writeFile(join(dir,'test.yaml'),stringify({
    settings:{artifactsDir:artifacts,captureErrorBodies:true},
    execution:[{executor:'selenium',scenario:'shop'}],
    modules:{selenium:{command:native.command,headless:true,...settings}},
    scenarios:{shop:{browser,variables:{sku:'initial',link:'#open'},dataSources:['rows.csv'],
      maxoperfStartVariableNames:['sku','link'],maxoperfSensitiveVariables:['token'],maxoperfAutoWait:2,
      timeout:'3s',requests}},
  }));
  await assert.rejects(exec(process.execPath,[cli,'-n','test.yaml'],{cwd:dir,env:{...process.env,HOME:dir},timeout:100000}),
    error=>{assert.doesNotMatch(error.stdout+error.stderr,/private-/);return error.code===1});
  assert.deepEqual(visits,['/','/paid','/checkout?item=private-book&copy=private-book&session=private-session&cart=private-cart&empty=','/start/initial/A','/']);
  const rows=(await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const measured=rows.filter(row=>row.outcome==='all'&&row.label!=='COMBINED');
  assert.equal(measured.length,requests.length);
  assert.deepEqual(measured.filter(row=>row.fail===1).map(row=>row.label).sort(),
    requests.slice(2).map(row=>row.label).sort());
  assert.ok(rows.some(row=>row.label==='No assertion fallback'&&row.outcome==='failed_assertion'));
  assert.deepEqual(measured.filter(row=>row.succ===1).map(row=>row.label).sort(),['Capture','Read [REDACTED]']);
  await native.assertAgrees(rows);
  for(const name of await readdir(artifacts,{recursive:true,withFileTypes:true}))
    if(name.isFile())assert.doesNotMatch(await readFile(join(name.parentPath,name.name),'utf8'),/private-(cart|book|session|response)/);
});
