// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {seleniumScenario} from '../dist/executors/functional/selenium-actions.js';
import {keepNativeReports} from './selenium-native-reports.mjs';

const compile=(actions,options={})=>seleniumScenario({requests:[{actions}],...options});
const block={if:'true',then:[{loop:'i',start:1,end:'${n}',do:[{foreach:'row',locators:[{css:'li'}],do:['clickByElement(row)']}]}]};

// integration feature: stepActions/switchWindow stepActions/maximizeWindow stepActions/clearCookies
test('generated Selenium accepts nested blocks, window and frame actions, and Firefox',()=>{
  const flat=['switchFrame(inner)','switchFrameByIdx(0)','switchFrameByID(a)','switchWindow(0)','closeWindow()','maximizeWindow()',
    'resizeWindow(800,600)','clearCookies()','echoString(hi)',{'typeSecretByID(q)':'pw'},{type:'drag',source:[{id:'a'}],target:[{id:'b'}]}];
  const plan=compile([block,...flat],{browser:'Firefox'});
  assert.equal(plan.browser,'firefox');
  assert.equal(plan.privateValues,true);
  assert.deepEqual(plan.transactions[0].actions.map(a=>a.kind),['if','switchFrame','switchFrame','switchFrame','switchWindow',
    'closeWindow','maximizeWindow','resizeWindow','clearCookies','echoString','type','drag']);
  assert.equal(plan.transactions[0].actions[3].value,'id=a');
});

// integration feature: stepActions/resizeWindow
test('generated Selenium rejects incomplete blocks before launch',()=>{
  for(const action of [
    {if:'true'},{if:'',then:['go(http://a)']},{if:'true',then:[],extra:1},
    {loop:'i',start:1,do:['go(http://a)']},{loop:'i',start:1,end:2,step:0,do:['go(http://a)']},{loop:'i',start:'x',end:2,do:['go(http://a)']},
    {foreach:'row',locators:[],do:['clickByElement(row)']},{foreach:'row',locators:[{css:'li'}],do:[]},
    'clickByElement(row)','resizeWindow(big)','switchFrame()',{type:'drag',source:[{id:'a'}]},
  ])assert.throws(()=>compile([action]),/Selenium/,JSON.stringify(action));
  assert.throws(()=>compile([],{browser:'webkit'}),/Chrome, Firefox and Safari/);
});

test('default-address prefixes relative request URLs only',()=>{
  const plan=seleniumScenario({'default-address':'http://a.test',requests:[{url:'/x'},{url:'http://b.test/y'}]});
  assert.deepEqual(plan.transactions.map(t=>t.actions[0].value),['http://a.test/x','http://b.test/y']);
});

const exec=promisify(execFile);
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const fixture=fileURLToPath(new URL('./fixtures/selenium-flow.yml',import.meta.url));
const env=process.env;
const browsers=[
  {browser:'chrome',skip:!(env.MINIPERF_TEST_SELENIUM_PYTEST&&env.MINIPERF_TEST_CHROME&&env.MINIPERF_TEST_CHROMEDRIVER),
    settings:{chromeBinary:env.MINIPERF_TEST_CHROME,driverPath:env.MINIPERF_TEST_CHROMEDRIVER,noSandbox:'true'}},
  {browser:'firefox',skip:!(env.MINIPERF_TEST_SELENIUM_PYTEST&&env.MINIPERF_TEST_FIREFOX&&env.MINIPERF_TEST_GECKODRIVER),
    settings:{firefoxBinary:env.MINIPERF_TEST_FIREFOX,geckodriverPath:env.MINIPERF_TEST_GECKODRIVER}},
];
const item=name=>`<li class=item onclick="fetch('/picked/${name}')">${name}</li>`;
const page=`<title>Start</title><ul>${item('A')}${item('B')}</ul><iframe name=inner src=/frame></iframe>
<input id=q type=password><button id=send onclick="fetch('/login?v='+document.getElementById('q').value)">Send</button>
<div id=from style="width:40px;height:40px;background:red" onmousedown="window.held=true">from</div>
<div id=to style="width:40px;height:40px;background:blue" onmouseup="if(window.held)fetch('/dropped')">to</div>`;

for(const {browser,skip,settings} of browsers)
  test(`${browser} runs generated loops, branches, element loops, frames and windows`,{skip:skip&&'requires pytest with Selenium, the browser and its driver',timeout:180000},async t=>{
    const visits=[];
    const server=createServer((req,res)=>{
      if(req.url==='/favicon.ico')return res.writeHead(204).end();
      visits.push(req.url);
      res.setHeader('content-type','text/html');
      if(req.url==='/start')return res.setHeader('set-cookie','seen=1; Path=/'),res.end(page);
      if(req.url==='/frame')return res.end(`<button id=framed onclick="fetch('/framed')">frame</button>`);
      if(req.url==='/cookies')return res.end(req.headers.cookie?'<title>kept</title>':'<title>cleared</title>');
      // Bug: a new Firefox tab could still be blank at the next title assertion.
      // Fix: openWindow must select its own handle and wait for navigation.
      if(req.url==='/popup')return setTimeout(()=>res.end(
        `<script>if (window.opener?.location.pathname === '/start') document.title = 'Popup';</script>`),350);
      res.end('ok');
    });
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    t.after(()=>new Promise(done=>server.close(done)));
    const dir=await mkdtemp(join(tmpdir(),'selenium-flow-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const origin='http://127.0.0.1:'+server.address().port;
    const config=join(dir,'flow.yml'),out=join(dir,'out');
    await writeFile(config,(await readFile(fixture,'utf8')).replaceAll('${ORIGIN}',origin)
      .replace('  flow:\n',`  flow:\n    browser: ${browser}\n`));
    const native=await keepNativeReports(dir,env.MINIPERF_TEST_SELENIUM_PYTEST);
    const overrides={...settings,command:native.command,headless:'true'};
    await exec(process.execPath,[cli,'-n',config,'-o','settings.artifacts-dir='+out,
      ...Object.entries(overrides).flatMap(([key,value])=>['-o',`modules.selenium.${key}=${value}`])],{cwd:dir,env:{...env,HOME:dir},timeout:150000})
      .catch(async error=>assert.fail(await readFile(join(out,'miniperf.log'),'utf8').catch(()=>error.stderr)));
    assert.deepEqual(visits.filter(url=>url!=='/frame'),['/start','/loop/1','/loop/2','/loop/3','/then','/else',
      '/start','/picked/A','/picked/B','/framed','/login?v=hunter2','/popup','/dropped','/cookies']);
    const saved=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    await native.assertAgrees(saved);
    const rows=saved.filter(row=>row.outcome==='all'&&row.label!=='COMBINED');
    assert.deepEqual(rows.map(row=>[row.label,row.succ,row.fail]).sort(),
      [['Branch',1,0],['Each',1,0],['Frame',1,0],['Loop',1,0],['Misc',1,0],['Window',1,0]]);
    assert.doesNotMatch(await readFile(join(out,'miniperf.log'),'utf8'),/hunter2/);
  });
