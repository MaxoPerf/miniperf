// tier: e2e
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmod,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

// One command runs one project that uses every key. Each row then checks what the server received or what the run saved.
const hits=[],k6=process.env.MINIPERF_K6_PATH;
let root,base;
const server=createServer((req,res)=>{
  let body='';
  req.on('data',chunk=>body+=chunk);
  req.on('end',()=>{
    const {method,arguments:args}=JSON.parse(body||'{}');
    hits.push({path:req.url,sku:args?.sku,headers:req.headers,at:performance.now()});
    if(req.url!=='/tool')return res.end('ok');
    res.writeHead(200,{'content-type':'application/json'})
      .end(JSON.stringify({schemaVersion:1,result:[method,args.sku,req.headers['x-lane']].join('-')}));
  });
});
const paths=start=>hits.map(({path})=>path).filter(path=>path.startsWith(start));
const hit=path=>hits.find(item=>item.path===path)??assert.fail('no request to '+path+' in '+paths('/').join(' '));

const files={
  'flows/pay.yaml':'steps: [{request: {url: "${config.base}/reviewed"}}]',
  'tools/shop.mjs':`export const price=({sku})=>'module-'+sku;
    export const sign=()=>({'x-signed':'yes'});
    export const slow=()=>new Promise(done=>setTimeout(done,5000));`,
  'tools/stock.py':'import os\ndef count(sku): return "-".join(["python", sku, os.environ.get("SHELF", "none")])\n',
  'tools/py':'#!/bin/sh\nSHELF=9 exec python3 "$@"\n',
  'tools/command.mjs':`import {readFileSync} from 'node:fs';
    const {method,arguments:args}=JSON.parse(readFileSync(0,'utf8'));
    console.log(JSON.stringify({schemaVersion:1,result:['command',method,args.sku,process.argv[2]].join('-')}));`,
  'tools/warehouse.mjs':`import {createInterface} from 'node:readline';
    createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line);
      const result={initialize:{protocolVersion:params?.protocolVersion,serverInfo:{name:'warehouse',version:'1.0.0'},capabilities:{tools:{}}},
        'tools/list':{tools:[{name:'find',inputSchema:{type:'object'}}]},
        'tools/call':{content:[{type:'text',text:'mcp-'+params?.arguments?.sku}]}}[method];
      if(id!==undefined)console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });`,
  'node_modules/shelf/package.json':'{"name":"shelf","version":"1.0.0","type":"module","exports":"./main.js"}',
  'node_modules/shelf/main.js':'export const top=({sku})=>"package-"+sku;',
  'plugins/parts.mjs':`import {appendFileSync} from 'node:fs';
    import {request} from 'node:http';
    export const contributions={
      schedulers:{two:{create:({visits})=>({admit:async(user,iteration)=>iteration<=visits})}},
      requestHooks:{mark:{create:({value})=>({beforeRequest(request){request.headers['x-hook']=value;}})}},
      transports:{own:{create:()=>({send:({url,method,headers,body,signal})=>new Promise((done,fail)=>{
        request(url,{method,signal,headers:{...headers,'x-transport':'own'}},response=>done({status:response.statusCode,headers:response.headers,
          body:response,discard:()=>response.destroy()})).on('error',fail).end(body);})})}},
      listeners:{log:{create:({file})=>({onSample(event){if(event.sampleKind==='request')appendFileSync(new URL('../'+file,import.meta.url),event.label+'\\n');}})}}};`,
};
const get=path=>({request:{url:path}});
const call=(name,save)=>({call:name,with:{sku:'a'},save});
const project={
  version:1,name:'Book shop',variablesLifetime:'virtualUser',
  config:{region:'us',tag:'spring'},profiles:{eu:{region:'eu'}},
  variables:{word:'project',cart:'none'},
  datasets:{books:{rows:[{id:7}],exhaustion:'reuse'}},
  headers:{'x-shop':'all','x-tag':'${config.tag}'},
  hooks:{beforeRequest:[{call:'shop.sign',save:'step.headers'}]},
  plugins:['./plugins/parts.mjs'],outputs:[{plugin:'parts:log',with:{file:'samples.log'}}],
  mcp:{servers:{warehouse:{command:'node',args:['tools/warehouse.mjs']}}},
  tools:{
    shop:{module:'./tools/shop.mjs',functions:{price:{},sign:{}}},shelf:{package:'shelf'},
    stock:{python:'./tools/stock.py'},own:{python:'./tools/stock.py',interpreter:'./tools/py'},
    script:{command:'node',args:['tools/command.mjs','fast']},store:{mcp:'warehouse'},
  },
  execution:[{scenario:'values'},{scenario:'tools'},{scenario:'cart',iterations:2},{scenario:'fresh',iterations:2},{scenario:'pinned'},
    {scenario:'parts'},{scenario:'visits',duration:'10s',scheduler:{plugin:'parts:two',with:{visits:3}}}].map(row=>({executor:'http',...row})),
  scenarios:{
    values:{variables:{word:'scenario'},thinkTime:'300ms',headers:{'x-shop':'values'},
      steps:[get('/config/${config.region}/${config.tag}'),get('/data/${data.books.id}'),get('/word/${word}'),get('/rules/a'),get('/other')]},
    tools:{steps:[call('shop.price','module'),call('shelf.top','package'),call('stock.count','python'),call('own.count','interpreter'),
      call('script.pack','command'),call('web.price','http'),call('store.find','mcp'),
      ...['module','package','python','interpreter','command','http','mcp'].map(name=>get('/'+name+'/${'+name+'}'))]},
    cart:{steps:[get('/word/${word}'),get('/cart/${cart}'),call('shop.price','cart')]},
    fresh:{variablesLifetime:'iteration',steps:[get('/fresh/${cart}'),call('shop.price','cart')]},
    pinned:{hooks:{before:[{call:'web.price',with:{sku:'first'}}],after:[{call:'web.price',with:{sku:'last'}}]},steps:[{use:'pay'}]},
    parts:{transport:{plugin:'parts:own'},requestHooks:[{plugin:'parts:mark',with:{value:'signed'}}],steps:[get('/parts')]},
    visits:{steps:[get('/visits/${iteration.id}')]},
  },
};
const write=(name,value)=>writeFile(join(root,name),typeof value==='string'?value:stringify(value));
const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:root,timeout:60000,
  env:{...process.env,HOME:root,XDG_CONFIG_HOME:root}});
const run=(file,...args)=>cli('run',file,'--trust-tools','--json',...args);
const saved=async(folder,end)=>readFile(join(root,folder,(await readdir(join(root,folder))).find(name=>name.endsWith(end))),'utf8');

before(async()=>{
  root=await mkdtemp(join(tmpdir(),'journey-keys-'));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  base='http://127.0.0.1:'+server.address().port;
  for(const [name,text] of Object.entries(files)){
    await mkdir(dirname(join(root,name)),{recursive:true});
    await write(name,text);
  }
  await chmod(join(root,'tools/py'),0o755);
  await write('shop.yaml',{...project,baseURL:base,config:{...project.config,base},headerRules:{[base+'/rules']:{'x-rule':'project'},[base+'/other']:{'x-rule':'project'}},
    tools:{...project.tools,web:{http:base+'/tool',headers:{'x-lane':'t1'}}},
    scenarios:{...project.scenarios,values:{...project.scenarios.values,headerRules:{[base+'/rules']:{'x-rule':'scenario'}}}}});
  const pin=async(...args)=>JSON.parse((await cli('project','pin-flows','shop.yaml','--scenario','pinned','--json',...args)).stdout);
  await pin('--apply','--revision',(await pin()).revision);
  await write('flows/pay.yaml',files['flows/pay.yaml'].replace('reviewed','changed'));
  const {stdout}=await run('shop.yaml','--profile','eu','--output','out');
  assert.equal(JSON.parse(stdout).failed,0);
},{timeout:90000});
after(()=>{server.closeAllConnections();server.close();return rm(root,{recursive:true,force:true});});

const same=(actual,expected)=>()=>assert.deepEqual(actual(),expected);
const tool=name=>same(()=>paths('/'+name+'/'),['/'+name+'/'+{package:'package-a',python:'python-a-none',interpreter:'python-a-9',
  command:'command-pack-a-fast',http:'price-a-t1',mcp:'mcp-a'}[name]]);
const rows=[
  [['projectKeys/version','projectKeys/scenarios','projectKeys/execution','scenarioKeys/steps'],
    same(()=>paths('/').length,5+1+7+4+2+3+1+3)],
  [['projectKeys/name'],async()=>assert.equal(JSON.parse(await saved('out','summary.json')).project,'Book shop')],
  [['projectKeys/baseURL'],()=>assert.equal(hit('/parts').headers.host,base.slice(7))],
  [['projectKeys/config','projectKeys/profiles'],same(()=>paths('/config/'),['/config/eu/spring'])],
  [['projectKeys/datasets'],same(()=>paths('/data/'),['/data/7'])],
  [['projectKeys/variables','scenarioKeys/variables'],same(()=>paths('/word/').sort(),['/word/project','/word/project','/word/scenario'])],
  [['projectKeys/variablesLifetime'],same(()=>paths('/cart/'),['/cart/none','/cart/module-a'])],
  [['scenarioKeys/variablesLifetime'],same(()=>paths('/fresh/'),['/fresh/none','/fresh/none'])],
  [['projectKeys/headers','scenarioKeys/headers'],same(()=>['/parts','/rules/a'].map(path=>[hit(path).headers['x-shop'],hit(path).headers['x-tag']]),[['all','spring'],['values','spring']])],
  [['projectKeys/headerRules','scenarioKeys/headerRules'],same(()=>['/other','/rules/a','/parts'].map(path=>hit(path).headers['x-rule']),['project','scenario',undefined])],
  [['projectKeys/hooks'],()=>assert.ok(hits.filter(({path})=>path!=='/tool').every(({headers})=>headers['x-signed']==='yes'))],
  [['scenarioKeys/hooks'],same(()=>hits.filter(item=>item.path==='/reviewed'||/^(first|last)$/.test(item.sku)).map(item=>item.sku??item.path),['first','/reviewed','last'])],
  [['scenarioKeys/thinkTime'],()=>assert.ok(hit('/word/scenario').at-hit('/data/7').at>=290)],
  [['scenarioKeys/flowSnapshot'],()=>{hit('/reviewed');assert.deepEqual(paths('/changed'),[]);}],
  [['projectKeys/plugins','projectKeys/outputs'],async()=>
    assert.equal((await readFile(join(root,'samples.log'),'utf8')).split('\n').filter(line=>line.startsWith('parts')).length,1)],
  [['executionKeys/scheduler'],same(()=>paths('/visits/'),['/visits/1','/visits/2','/visits/3'])],
  [['scenarioKeys/transport'],same(()=>['/parts','/other'].map(path=>hit(path).headers['x-transport']),['own',undefined])],
  [['scenarioKeys/requestHooks'],same(()=>['/parts','/other'].map(path=>hit(path).headers['x-hook']),['signed',undefined])],
  [['projectKeys/tools','toolKeys/module'],same(()=>paths('/module/'),['/module/module-a'])],
  [['toolKeys/package'],tool('package')],[['toolKeys/python'],tool('python')],[['toolKeys/interpreter'],tool('interpreter')],
  [['toolKeys/command','toolKeys/args'],tool('command')],[['toolKeys/http','toolKeys/headers'],tool('http')],[['projectKeys/mcp','toolKeys/mcp'],tool('mcp')],
];
// feature: projectKeys/version projectKeys/scenarios projectKeys/execution projectKeys/name projectKeys/baseURL projectKeys/config projectKeys/profiles
// feature: projectKeys/datasets projectKeys/variables projectKeys/variablesLifetime projectKeys/headers projectKeys/headerRules projectKeys/hooks projectKeys/plugins projectKeys/outputs projectKeys/mcp projectKeys/tools
// feature: executionKeys/scheduler scenarioKeys/hooks scenarioKeys/steps scenarioKeys/variables scenarioKeys/variablesLifetime scenarioKeys/headers scenarioKeys/headerRules scenarioKeys/thinkTime scenarioKeys/flowSnapshot scenarioKeys/transport scenarioKeys/requestHooks
// feature: toolKeys/module toolKeys/package toolKeys/python toolKeys/interpreter toolKeys/command toolKeys/args toolKeys/http toolKeys/headers toolKeys/mcp
for(const [features,check] of rows)test(features.join(' '),check);

// The same command stops with an error or reports a failed run. `sent` is what the server got before.
const one=(extra,step=get('/no'),scenario={})=>({version:1,...extra,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{...scenario,steps:[step]}}});
const refusals=[
  ['projectKeys/version',{...one({}),version:2},/Unsupported journey version/],
  ['projectKeys/reporting',one({reporting:[{module:'passfail',criteria:['hits>0']}]},get('/counted')),/hits/,['/counted']],
  ['scenarioKeys/flowSnapshot',one({},get('/no'),{flowSnapshot:'0'.repeat(64)}),/snapshot/],
  ['scenarioKeys/requestHooks',one({plugins:['./plugins/parts.mjs']},get('/no'),{requestHooks:[{plugin:'parts:gone'}]}),/parts:gone/],
  ['toolKeys/functions',one({tools:{shop:{module:'./tools/shop.mjs',functions:{price:{}}}}},{call:'shop.sign'}),/Undeclared tool shop\.sign/],
  ['toolKeys/timeoutMs',one({tools:{shop:{module:'./tools/shop.mjs',timeoutMs:200}}},{call:'shop.slow'}),/shop\.slow.*timed out|timed out.*shop\.slow/s],
];
// feature: projectKeys/version projectKeys/reporting scenarioKeys/flowSnapshot scenarioKeys/requestHooks toolKeys/functions toolKeys/timeoutMs
for(const [feature,text,message,sent=[]] of refusals)test(feature+' fails the command',async()=>{
  hits.length=0;
  const name=feature.replace('/','-')+'.yaml';
  await write(name,{baseURL:base,...text});
  const error=await run(name).then(()=>assert.fail('the command passed'),error=>error);
  assert.match(error.stdout+error.stderr,message);
  assert.ok(error.code>0);
  assert.deepEqual(paths('/'),sent);
});

// feature: projectKeys/driverVersion
test('driverVersion lets k6 run at that version and stops any other before traffic',{skip:!k6&&'needs MINIPERF_K6_PATH'},async()=>{
  hits.length=0;
  const version=/k6(?:\.exe)? v([\d.]+)/.exec((await promisify(execFile)(k6,['version'])).stdout)[1];
  const pinned=async driverVersion=>{
    await write('pinned.yaml',one({driverVersion},{request:{url:base+'/pinned',status:200}}));
    return cli('run','pinned.yaml','--executor','k6','--allow-generated','--json');
  };
  await assert.rejects(pinned('0.0.1'),error=>error.code>0&&(error.stdout+error.stderr).includes('pins k6 0.0.1, this host runs '+version));
  assert.deepEqual(paths('/'),[]);
  await pinned(version);
  assert.deepEqual(paths('/'),['/pinned']);
});
