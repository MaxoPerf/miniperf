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

const compile=(actions,options={})=>seleniumScenario({requests:[{actions}],...options});
const each=(...actions)=>({foreach:'r',locators:[{css:'li'}],do:actions});

test('every typeSecret spelling withholds private values',()=>{
  const structured=type=>({type,locators:[{id:'q'}],param:'pw',value:null});
  for(const action of [{'typeSecretByID(q)':'pw'},{'typesecretByID(q)':'pw'},{'TYPESECRETBYCSS(#q)':'pw'},
    structured('typeSecret'),structured('typesecret'),
    {if:'true',then:[{loop:'i',start:1,end:2,do:[each({'typesecretByElement(r)':'pw'})]}]}])
    assert.equal(compile([action]).privateValues,true,JSON.stringify(action));
  assert.equal(compile([{'typeByID(q)':'typeSecret'}]).privateValues,undefined);
});

test('waitFor byElement compiles the same way in shorthand and structured form',()=>{
  const actions=compile([each('waitForByElement(r, visible)',{type:'waitFor',locators:[{byElement:'r'}],param:'visible'})])
    .transactions[0].actions[0].do;
  assert.deepEqual(actions[0],actions[1]);
  assert.throws(()=>compile(['waitForByElement(r, visible)']),/foreach/);
});

// integration feature: stepActions/echoString
test('locator strategies the browser cannot run are rejected before launch',()=>{
  for(const action of [{foreach:'r',locators:[{shadow:'#host, li'}],do:['echoString(x)']},
    each('switchFrameByElement(r)'),'switchFrameByShadow(#host)'])
    assert.throws(()=>compile([action]),/Selenium/,JSON.stringify(action));
});

test('browser vendor options are validated instead of dropped',()=>{
  const chrome=options=>compile([],{capabilities:{'goog:chromeOptions':options}});
  const firefox=options=>compile([],{browser:'firefox',capabilities:{'moz:firefoxOptions':options}});
  chrome({args:['--x'],binary:'/b',prefs:{a:1},excludeSwitches:['enable-automation'],extensions:['Q3Iy'],mobileEmulation:{deviceName:'x'}});
  firefox({args:['-x'],binary:'/b',prefs:{a:1}});
  for(const options of ['--x',{args:'--x'},{args:[1]},{binary:1},{prefs:[]},{excludeSwitches:'a'},{extensions:[{}]},{mobileEmulation:'x'}])
    assert.throws(()=>chrome(options),/Selenium/,JSON.stringify(options));
  for(const options of [[],{args:'-x'},{prefs:'a'},{log:{level:'trace'}},{profile:'x'}])
    assert.throws(()=>firefox(options),/Selenium/,JSON.stringify(options));
});

const exec=promisify(execFile);
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const env=process.env;
const chrome={skip:!(env.MINIPERF_TEST_SELENIUM_PYTEST&&env.MINIPERF_TEST_CHROME&&env.MINIPERF_TEST_CHROMEDRIVER),
  settings:{chromeBinary:env.MINIPERF_TEST_CHROME,driverPath:env.MINIPERF_TEST_CHROMEDRIVER,noSandbox:true,headless:true}};
const firefox={skip:!(env.MINIPERF_TEST_SELENIUM_PYTEST&&env.MINIPERF_TEST_FIREFOX&&env.MINIPERF_TEST_GECKODRIVER),
  settings:{firefoxBinary:env.MINIPERF_TEST_FIREFOX,geckodriverPath:env.MINIPERF_TEST_GECKODRIVER,headless:true}};
const skipped=browser=>browser.skip&&'requires pytest with Selenium, the browser and its driver';

async function serve(t,handler) {
  const server=createServer(handler);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>new Promise(done=>server.close(done)));
  const dir=await mkdtemp(join(tmpdir(),'selenium-gaps-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {dir,origin:'http://127.0.0.1:'+server.address().port};
}
async function run(dir,browser,scenario,name='out') {
  const out=join(dir,name),config=join(dir,name+'.yml');
  await writeFile(config,JSON.stringify({execution:[{executor:'selenium',scenario:'gap'}],scenarios:{gap:scenario},
    modules:{selenium:{...browser.settings,command:env.MINIPERF_TEST_SELENIUM_PYTEST}}}));
  const result=await exec(process.execPath,[cli,'-n',config,'-o','settings.artifacts-dir='+out],
    {cwd:dir,env:{...env,HOME:dir},timeout:90000}).catch(error=>error);
  return {out,code:result.code??0,output:result.stdout+result.stderr};
}
async function contents(folder) {
  const found=[];
  for(const entry of await readdir(folder,{withFileTypes:true,recursive:true}))
    if(entry.isFile())found.push([entry.name,await readFile(join(entry.parentPath,entry.name),'utf8')]);
  return found;
}

test('typeSecret literals stay out of every run artifact',{skip:skipped(chrome),timeout:200000},async t=>{
  const posted=[];
  const {dir,origin}=await serve(t,(req,res)=>{
    res.setHeader('content-type','text/html');
    if(req.method!=='POST')return res.end('<form method=post action=/login><input id=q name=pw type=password><button id=send>Send</button></form>');
    let body='';
    req.on('data',part=>body+=part).on('end',()=>{posted.push(body);res.writeHead(401).end('rejected '+body);});
  });
  const actions={shorthand:{'typesecretByID(q)':'TOPSECRET99'},
    structured:{type:'typesecret',locators:[{id:'q'}],param:'TOPSECRET99',value:null}};
  for(const [name,action] of Object.entries(actions)) {
    const {out,output}=await run(dir,chrome,{requests:[{url:origin,actions:[action,'clickByID(send)',{pauseFor:'500ms'},'assertTitle(never)']}]},name);
    const files=await contents(out);
    assert.ok(files.some(([file])=>file.startsWith('effective')),output);
    for(const [file,text] of files)assert.doesNotMatch(text,/TOPSECRET99/,name+' '+file);
    assert.doesNotMatch(output,/TOPSECRET99/,name);
  }
  assert.deepEqual(posted,['pw=TOPSECRET99','pw=TOPSECRET99']);
});

const list=`<ul><li><button>A</button></li><li><button>B</button></li></ul><div id=host></div>
<div id=to style="width:40px;height:40px;background:blue" onmouseup="if(window.held)fetch('/dropped')">to</div>
<script>const root=document.getElementById('host').attachShadow({mode:'open'});
root.innerHTML='<div id=from style="width:40px;height:40px;background:red">from</div>';
root.getElementById('from').onmousedown=()=>{window.held=true};</script>`;

for(const [name,browser] of Object.entries({chrome,firefox}))
  test(`${name} waits on element-loop items, repeats named screenshots and drags from a shadow root`,{skip:skipped(browser),timeout:100000},async t=>{
    const visits=[];
    const {dir,origin}=await serve(t,(req,res)=>{
      if(req.url!=='/favicon.ico')visits.push(req.url);
      res.setHeader('content-type','text/html');
      res.end(req.url==='/'?list:'ok');
    });
    const {out,code,output}=await run(dir,browser,{browser:name,timeout:'5s',requests:[{url:origin,actions:[
      each('waitForByElement(r, visible)',{type:'waitFor',locators:[{byElement:'r'},{css:'button'}],param:'clickable',value:null},'screenshot(a.png)'),
      {loop:'i',start:1,end:2,do:['screenshot(b.png)']},
      each({type:'scriptEval',param:"document.querySelector('li').remove()"},
        {if:"!document.querySelector('li')",then:['waitForByElement(r, notpresent)']}),
      {type:'drag',source:[{shadow:'#host, #from'}],target:[{id:'to'}]},{pauseFor:'300ms'},
    ]}]});
    assert.equal(code,0,output);
    assert.deepEqual(visits,['/','/dropped']);
    const shots=(await readdir(out,{recursive:true})).filter(file=>file.endsWith('.png')).map(file=>file.split(/[\\/]/).at(-1)).sort();
    assert.deepEqual(shots,['a-2.png','a.png','b-2.png','b.png']);
  });

const agent='MiniPerfProbe/1';
for(const [name,browser,capabilities] of [
  ['chrome prefs and mobileEmulation',chrome,{'goog:chromeOptions':{prefs:{'intl.accept_languages':'fr-CH'},mobileEmulation:{userAgent:agent},excludeSwitches:['enable-automation']}}],
  ['firefox prefs',firefox,{'moz:firefoxOptions':{prefs:{'intl.accept_languages':'fr-CH','general.useragent.override':agent}}}],
])
  test(`${name} reach the browser`,{skip:skipped(browser),timeout:100000},async t=>{
    const seen=[];
    const {dir,origin}=await serve(t,(req,res)=>{
      if(req.url==='/')seen.push([req.headers['user-agent'],req.headers['accept-language'].split(/[,;]/)[0]]);
      res.end('ok');
    });
    const {code,output}=await run(dir,browser,{browser:name.split(' ')[0],capabilities,requests:[origin+'/']});
    assert.equal(code,0,output);
    assert.deepEqual(seen,[[agent,'fr-CH']]);
  });
