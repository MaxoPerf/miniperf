// tier: e2e
import {after,before,describe,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {firefox} from 'playwright-core';
import {stringify} from 'yaml';

const skip=!process.env.MINIPERF_TEST_CHROME?'Set MINIPERF_TEST_CHROME to a Chrome executable':
  !existsSync(firefox.executablePath())&&'Install the Playwright firefox';
let cwd,url,hits=[],report;
// Every page reports the language and the width that its browser gave it.
const page=`<title>Shop</title><button id=buy onclick="fetch('/bought'+location.pathname)">Buy</button>
<script>fetch('/seen'+location.pathname+'/'+navigator.language+'/'+innerWidth)</script>`;
const server=createServer((req,res)=>{
  const agent=req.headers['user-agent'];
  hits.push({path:req.url,by:/(Firefox|Chrome)\//.exec(agent)?.[1]??agent});
  res.writeHead(200,{'content-type':'text/html'}).end(page);
});
const paths=start=>hits.map(({path})=>path).filter(path=>path.startsWith(start));
const by=path=>hits.filter(hit=>hit.path===path).map(hit=>hit.by).sort();
async function run(document,...args){
  await writeFile(join(cwd,'shop.yaml'),typeof document==='string'?document:stringify({version:1,...document}));
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','shop.yaml','--trust-tools','--json','--output','out',...args],
    {cwd,timeout:60000,env:process.env});
  return JSON.parse(stdout);
}
const open=name=>[{go:url+name},{assertText:{css:'#buy',expected:'Buy'}}];

describe('browser keys',{skip},()=>{
  before(async()=>{
    cwd=await mkdtemp(join(tmpdir(),'journey-browser-keys-'));
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    url='http://127.0.0.1:'+server.address().port+'/';
    await writeFile(join(cwd,'pages.yaml'),'elements: {buy: {css: "#buy"}}');
    await writeFile(join(cwd,'cart.mjs'),'export class Cart{constructor(page){this.page=page} title(){return this.page.title()}}');
    report=await run({browser:{name:'chrome',locale:'de-DE'},pages:{shop:'pages.yaml'},
      tools:{cart:{module:'./cart.mjs',class:'Cart',inject:['page']}},
      execution:[{scenario:'plain'},{scenario:'own'},{scenario:'matrix'},{scenario:'row',browser:'firefox'},{scenario:'page'},{scenario:'mixed'}],
      scenarios:{
        plain:{steps:open('plain')},row:{steps:open('row')},
        own:{browser:{locale:'fr-FR',viewport:{width:500,height:400}},steps:open('own')},
        matrix:{browsers:['chrome','firefox'],steps:open('matrix')},
        page:{steps:[...open('page'),{click:'shop.buy'},{call:'cart.title',save:'title'},{request:{url:url+'title/${title}'}}]},
        mixed:{load:{protocolVus:2,browserVus:1},steps:[{request:{url:url+'mixed'}}]},
      }});
  },{timeout:90000});
  after(()=>{server.closeAllConnections();server.close();return rm(cwd,{recursive:true,force:true});});

  // feature: projectKeys/browser scenarioKeys/browser
  test('a scenario browser replaces single options of the project browser',()=>{
    assert.deepEqual([paths('/seen/plain'),by('/plain')],[['/seen/plain/de-DE/1280'],['Chrome']]);
    assert.deepEqual([paths('/seen/own'),by('/own')],[['/seen/own/fr-FR/500'],['Chrome']]);
  });
  // feature: executionKeys/browser scenarioKeys/browsers
  test('an execution selects one browser and a scenario selects several',()=>{
    assert.deepEqual(by('/row'),['Firefox']);
    assert.deepEqual(by('/matrix'),['Chrome','Firefox']);
  });
  // feature: projectKeys/pages
  test('a page map names the element to click',()=>assert.deepEqual(paths('/bought'),['/bought/page']));
  // feature: toolKeys/class toolKeys/inject
  test('a tool class gets the live page',()=>assert.deepEqual(paths('/title'),['/title/Shop']));
  // feature: scenarioKeys/load
  test('load splits one scenario into HTTP users and browser users',()=>{
    assert.deepEqual(report.mixedVus,{protocol:2,browser:1});
    assert.equal(paths('/mixed').length,3);
  });

  const refused={
    'executionKeys/browser':[{execution:[{scenario:'shop',browser:'netscape'}]},{},/browser/i],
    'scenarioKeys/browsers':[{},{browsers:['chrome','chrome']},/Expected distinct browser names/],
    'scenarioKeys/load':[{},{load:{protocolVus:0}},/protocolVus or browserVus above 0/],
    'toolKeys/inject':[{tools:{cart:{module:'./cart.mjs',class:'Cart',inject:['browser']}}},{steps:[{call:'cart.title'}]},/Invalid or missing tool cart/],
  };
  for(const [feature,[project,scenario,message]] of Object.entries(refused))test('a wrong value stops the command: '+feature,async()=>{
    hits=[];
    await assert.rejects(run({...project,scenarios:{shop:{steps:open('shop'),...scenario}}}),error=>error.code>0&&message.test(error.stderr));
    assert.deepEqual(hits,[]);
  });

  // feature: scenarioKeys/recordedResponses
  test('recordedResponses answer a deterministic run and a changed recording stops it',async()=>{
    const recorded=body=>JSON.stringify([{method:'GET',url:url+'saved',status:200,headers:{'content-type':'text/html'},body:Buffer.from(body).toString('base64')}]);
    const text=recorded('<title>Saved</title><p id=from>recording</p>');
    const project=stringify({version:1,browser:'chrome',scenarios:{shop:{recordedResponses:{sha256:createHash('sha256').update(text).digest('hex'),count:1},
      steps:[{go:url+'saved'},{assertText:{css:'#from',expected:'recording'}}]}}});
    hits=[];
    await writeFile(join(cwd,'shop.recordedResponses.json'),text);
    assert.equal((await run(project,'--deterministic')).failed,0);
    await writeFile(join(cwd,'shop.recordedResponses.json'),recorded('<p id=from>recording!</p>'));
    await assert.rejects(run(project,'--deterministic'),error=>error.code>0&&/do not match the project/.test(error.stderr));
    assert.deepEqual(hits,[]);
  });
});
