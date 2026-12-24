// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const env=process.env;
const page=`<title>Shop</title><button id="buy">Buy</button><p id="done" hidden>Bought</p>
<script>buy.onclick=()=>fetch('/bought',{method:'POST'}).then(()=>{done.hidden=false;})</script>`;

/** A shop with a slow page, and a run of the real command against it. */
async function shop(t) {
  const seen={};
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    seen[req.method+' '+req.url]=(seen[req.method+' '+req.url]??0)+1;
    setTimeout(()=>res.writeHead(req.url==='/gone'?404:200,{'Content-Type':'text/html'}).end(page),req.url==='/slow'?1000:0);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const dir=await mkdtemp(join(tmpdir(),'engine-'));
  t.after(()=>{server.closeAllConnections();server.close();return rm(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const run=async(plan,extra)=>{
    await writeFile(join(dir,'plan.json'),JSON.stringify({settings:{'artifacts-dir':'out'},...plan}));
    return new Promise(done=>execFile(process.execPath,[resolve('dist/cli.js'),'-n','plan.json'],
      {cwd:dir,env:{...env,...extra},timeout:110000},(error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr})));
  };
  return {dir,url,seen,run};
}

const requests=url=>({requests:[{url:url+'/slow',label:'slow'},{url:url+'/fast',label:'fast'}]});
const need=(...names)=>names.some(name=>!env[name])&&'Set '+names.join(' and ');
const twice={concurrency:1,iterations:2};
const http={'GET /slow':2,'GET /fast':2};
const browser={'GET /slow':1,'GET /fast':1,'POST /bought':1};
const engines={
  k6:{skip:need('MINIPERF_K6_PATH'),load:twice,scenario:requests,hits:http},
  jmeter:{skip:need('MINIPERF_JMETER_PATH'),load:twice,scenario:requests,hits:http},
  gatling:{skip:need('MINIPERF_GATLING_PROJECT'),load:twice,scenario:requests,hits:http,
    module:{path:env.MINIPERF_GATLING_PATH??resolve(env.MINIPERF_GATLING_PROJECT??'','mvnw')}},
  // Locust counts requests, not passes through the list.
  locust:{skip:need('MINIPERF_LOCUST_PATH'),load:{concurrency:1,iterations:4},scenario:requests,hits:http,tier:'request'},
  selenium:{skip:need('MINIPERF_TEST_SELENIUM_PYTEST','MINIPERF_TEST_CHROME','MINIPERF_TEST_CHROMEDRIVER'),hits:browser,
    scenario:url=>({requests:[{label:'slow',url:url+'/slow'},
      {label:'fast',url:url+'/fast',actions:['clickByID(buy)','waitForByID(done, visible)']}]}),
    module:{command:env.MINIPERF_TEST_SELENIUM_PYTEST,chromeBinary:env.MINIPERF_TEST_CHROME,driverPath:env.MINIPERF_TEST_CHROMEDRIVER,headless:true,noSandbox:true}},
  playwright:{skip:need('MINIPERF_TEST_PLAYWRIGHT','MINIPERF_TEST_CHROME','NODE_PATH'),hits:browser,
    async scenario(url,dir) {
      await symlink(env.NODE_PATH,join(dir,'node_modules'));
      await writeFile(join(dir,'shop.spec.js'),`const {test,expect}=require('@playwright/test');
test.use({launchOptions:{executablePath:${JSON.stringify(env.MINIPERF_TEST_CHROME)},args:['--no-sandbox']}});
test('slow',async({page})=>{await page.goto('${url}/slow');});
test('fast',async({page})=>{await page.goto('${url}/fast');await page.click('#buy');await expect(page.locator('#done')).toBeVisible();});`);
      return {script:'shop.spec.js'};
    },
    module:{command:env.MINIPERF_TEST_PLAYWRIGHT}},
};
// feature: executors/k6
test('k6 browser: clicks through the shop and a failing criterion decides the exit code',{
  skip:need('MINIPERF_K6_PATH','MINIPERF_TEST_CHROME')||(env.MINIPERF_SKIP_K6_BROWSER&&'k6 browser is off'),timeout:120000,
},async t=>{
  const {dir,url,seen,run}=await shop(t);
  await writeFile(join(dir,'shop.js'),`import {browser} from 'k6/browser';
export const options={scenarios:{ui:{executor:'shared-iterations',vus:1,iterations:1,options:{browser:{type:'chromium'}}}}};
export default async function() {
  const page=await browser.newPage();
  try {
    await page.goto('${url}/slow');
    await page.locator('#buy').click();
    await page.locator('#done').waitFor();
  } finally {await page.close();}
}`);
  const {code,output}=await run({
    execution:[{executor:'k6',scenario:'shop'}],scenarios:{shop:{script:'shop.js'}},
    reporting:[{module:'passfail',criteria:['avg-rt>900ms, continue as failed','fail>0%, continue as failed']}],
  },{K6_BROWSER_EXECUTABLE_PATH:env.MINIPERF_TEST_CHROME});
  assert.equal(code,3,output);
  assert.deepEqual(seen,{'GET /slow':1,'POST /bought':1});
  assert.match(output,/FAILED\s+avg-rt > 900ms/);
  assert.match(output,/ok\s+fail > 0%/);
});

// feature: executors/external
test('external: runs its command and passes on the exit code of a failing one',async t=>{
  const {dir,url,seen,run}=await shop(t);
  await writeFile(join(dir,'client.mjs'),'const {status}=await fetch(process.argv[2]);process.exit(status===200?0:7);');
  const command=address=>({execution:[{executor:'external',cmdline:`"${process.execPath}" client.mjs "${address}"`}]});
  const passed=await run(command(url+'/fast'));
  assert.equal(passed.code,0,passed.output);
  assert.deepEqual(seen,{'GET /fast':1});
  const failed=await run(command(url+'/gone'));
  assert.equal(failed.code,1,failed.output);
  assert.match(failed.output,/external command exited 7/);
});

// feature: executors/k6 executors/jmeter executors/gatling executors/locust executors/selenium executors/playwright
for(const [name,{skip,load,scenario,module,hits,tier='transaction'}] of Object.entries(engines))
  test(name+': runs its workload and a failing criterion decides the exit code',{skip,timeout:120000},async t=>{
    const {dir,url,seen,run}=await shop(t);
    const criterion=(label,threshold)=>({subject:'avg-rt',label,condition:'>',threshold,tier});
    const {code,output}=await run({
      execution:[{executor:name,scenario:'shop',...load}],scenarios:{shop:await scenario(url,dir)},
      ...(module&&{modules:{[name]:module}}),
      reporting:[{module:'passfail',criteria:[criterion('slow','900ms'),criterion('fast','1h'),{subject:'fail',condition:'>',threshold:'0%',tier}]}],
    });
    assert.equal(code,3,output);
    assert.deepEqual(seen,hits);
    assert.match(output,/FAILED\s+avg-rt of slow > 900ms/);
    assert.match(output,/ok\s+avg-rt of fast > 1h/);
    assert.match(output,/ok\s+fail > 0%/);
    const rows=(await readFile(join(dir,'out/maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse)
      .filter(row=>row.outcome==='passed'&&row.sample_kind===tier);
    const count=label=>rows.reduce((sum,row)=>row.label.includes(label)?sum+row.count:sum,0);
    assert.deepEqual([count('slow'),count('fast')],[hits['GET /slow'],hits['GET /fast']]);
  });
