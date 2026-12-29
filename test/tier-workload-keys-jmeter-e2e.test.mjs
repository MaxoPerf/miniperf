// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js'),path=process.env.MINIPERF_JMETER_PATH,skip=!path&&'Set MINIPERF_JMETER_PATH to a JMeter 5.6 launcher';
const image=body=>[200,{'content-type':'text/html'},body];

/** Runs JMeter on the scenarios one after another against a server that records what arrives. */
async function run(t,scenarios,{load={},settings={},files={},env={}}={}){
  const seen=[];
  let active=0,peak=0;
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    seen.push({at:Date.now(),path:req.url,method:req.method,headers:req.headers,body:Buffer.concat(chunks)});
    const slow=req.url.startsWith('/slow');
    if(slow)peak=Math.max(peak,++active);
    const [status,headers,body]={
      '/login':[200,{'set-cookie':'session=s1; Path=/'},'id=[one] id=[two]'],
      '/cached':[200,{'cache-control':'max-age=600','last-modified':'Mon, 01 Jan 2024 00:00:00 GMT'},'cached'],
      '/moved':[302,{location:'/landed'},''],
      '/page':image('<img src="/slow/1.png"><img src="/slow/2.png"><img src="/skip/3.png">'),
    }[req.url]??[200,{},'ok'];
    setTimeout(()=>{if(slow)active--;res.writeHead(status,headers).end(body);},slow?250:0);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const cwd=await mkdtemp(join(tmpdir(),'workload-jmeter-'));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(cwd,{recursive:true,force:true});});
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  const address='http://127.0.0.1:'+server.address().port;
  await writeFile(join(cwd,'run.yml'),JSON.stringify({settings:{'artifacts-dir':'out'},modules:{jmeter:{path,...settings},local:{sequential:true}},
    execution:Object.keys(scenarios).map(scenario=>({executor:'jmeter',concurrency:1,iterations:1,scenario,...load[scenario]})),
    scenarios:Object.fromEntries(Object.entries(scenarios).map(([name,scenario])=>[name,{'default-address':address,...scenario}]))}));
  const {code,text}=await new Promise(done=>execFile(process.execPath,[cli,'-n','run.yml'],{cwd,env:{...process.env,HOME:cwd,...env},timeout:90000},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
  const out=join(cwd,'out'),kpis=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const plans=await Promise.all((await readdir(out).catch(()=>[])).filter(name=>name.startsWith('jmeter-')).map(name=>readFile(join(out,name,'generated.jmx'),'utf8').catch(()=>'')));
  return {code,text,seen,plans,peak,labels:[...new Set(kpis.map(row=>row.label))],
    average:label=>{const row=kpis.find(row=>row.label===label&&row.outcome==='all');return row.sum_rt_ms/row.count;}};
}

// feature: workloadKeys/jmeter workloadKeys/requests workloadKeys/default-address workloadKeys/store-cookie workloadKeys/store-cache workloadKeys/use-dns-cache-mgr
// feature: workloadKeys/think-time workloadKeys/follow-redirects workloadKeys/content-encoding workloadKeys/body-file workloadKeys/upload-files workloadKeys/mime-type
// feature: workloadKeys/extract-boundary workloadKeys/match-no workloadKeys/from-variable workloadKeys/default-empty workloadKeys/data-sources workloadKeys/variable-names
test('request settings reach the target through a real JMeter',{timeout:120000,skip},async t=>{
  const boundary=extra=>({left:'[',right:']',...extra});
  const result=await run(t,{shop:{'store-cookie':true,'store-cache':true,'use-dns-cache-mgr':true,'content-encoding':'ISO-8859-1','think-time':'300ms',
    'data-sources':[{path:'books.csv','variable-names':'isbn,title'}],requests:[
      {url:'/login','extract-boundary':{second:boundary({'match-no':2}),inner:boundary({left:'t',right:'o',scope:'variable','from-variable':'second'}),
        absent:boundary({left:'<',right:'>',default:'','default-empty':true}),fallback:boundary({left:'<',right:'>'})}},
      {url:'/item?second=${second}&inner=${inner}&absent=${absent}&fallback=${fallback}&isbn=${isbn}&title=${title}','think-time':'1ms'},
      '/cached','/cached',{url:'/moved','follow-redirects':false},'/moved',
      {url:'/latin',method:'POST',body:{name:'é'}},{url:'/utf',method:'POST','content-encoding':'UTF-8',body:{name:'é'}},
      {url:'/raw',method:'POST','body-file':'raw.bin'},
      {url:'/form',method:'POST','upload-files':[{path:'raw.bin',param:'book','mime-type':'application/x-book'}]},
    ]},
    // The same requests without a cookie, cache, or DNS manager.
    plain:{requests:['/login','/cached','/cached','/after']},
  },{files:{'books.csv':'978,Dune\n','raw.bin':'\u0001raw'}});
  assert.equal(result.code,0,result.text);
  const {seen,plans}=result,split=seen.findIndex((row,i)=>i&&row.path==='/login');
  const shop=seen.slice(0,split),plain=seen.slice(split),at=url=>shop.find(row=>row.path===url);
  assert.deepEqual(shop.map(row=>row.path),['/login','/item?second=two&inner=w&absent=&fallback=NOT_FOUND&isbn=978&title=Dune','/cached','/moved','/moved','/landed','/latin','/utf','/raw','/form']);
  assert.deepEqual(plain.map(row=>row.path),['/login','/cached','/cached','/after']);
  assert.equal(at('/raw').headers.cookie,'session=s1');
  assert.equal(plain.at(-1).headers.cookie,undefined);
  assert.equal(at('/latin').body.toString(),'name=%E9');
  assert.equal(at('/utf').body.toString(),'name=%C3%A9');
  assert.equal(at('/raw').body.toString(),'\u0001raw');
  assert.match(at('/form').body.toString(),/name="book"[\s\S]*Content-Type: application\/x-book[\s\S]*\u0001raw/);
  // The scenario waits before each request; one request replaces the wait.
  assert.ok(shop[1].at-shop[0].at<300,'own think-time');
  assert.ok(shop[2].at-shop[1].at>=290,'inherited think-time');
  assert.deepEqual(plans.map(plan=>plan.includes('<DNSCacheManager')).sort(),[false,true]);
});

// feature: workloadKeys/http-defaults workloadKeys/retrieve-resources workloadKeys/retrieve-resources-regex workloadKeys/concurrent-pool-size workloadKeys/force-parent-sample workloadKeys/include-timers workloadKeys/hold-for workloadKeys/ramp-up
test('resources, transactions and the load profile change what JMeter sends and reports',{timeout:120000,skip},async t=>{
  const page={'retrieve-resources':true,'retrieve-resources-regex':'.*/slow/.*',requests:['/page']};
  const paced={'think-time':'400ms',requests:[{transaction:'with timers','include-timers':true,'force-parent-sample':false,do:['/child']},{transaction:'without timers',do:['/hidden']}],'force-parent-sample':true};
  const one=await run(t,{single:{...page,'concurrent-pool-size':1}});
  assert.equal(one.code,0,one.text);
  assert.deepEqual([one.seen.map(row=>row.path),one.peak],[['/page','/slow/1.png','/slow/2.png'],1]);
  const result=await run(t,{pooled:{...page,'concurrent-pool-size':2},standard:{'http-defaults':'standard',requests:['/login','/page']},paced,
    timed:{'think-time':'200ms',requests:['/timed?${__threadNum}']}},{load:{timed:{concurrency:2,iterations:undefined,'ramp-up':'2s','hold-for':'2s'}}});
  assert.equal(result.code,0,result.text);
  assert.equal(result.peak,2);
  const paths=result.seen.map(row=>row.path),standard=result.seen.slice(paths.indexOf('/login'),paths.indexOf('/child'));
  assert.deepEqual(standard.map(row=>row.path).sort(),['/login','/page','/skip/3.png','/slow/1.png','/slow/2.png']);
  assert.ok(standard.slice(1).every(row=>row.headers.cookie==='session=s1'));
  assert.ok(result.labels.includes('/child'));
  assert.ok(result.labels.includes('without timers')&&!result.labels.includes('/hidden'));
  assert.ok(result.average('with timers')>=390,String(result.average('with timers')));
  assert.ok(result.average('without timers')<390,String(result.average('without timers')));
  const timed=result.seen.filter(row=>row.path.startsWith('/timed')),start=timed[0].at;
  // It starts a second later. The first request of a JMeter that has just started can be late itself on a busy machine.
  const second=timed.find(row=>row.path==='/timed?2').at-start;
  assert.ok(second>=300,'the second user starts only '+second+' ms later');
  const total=timed.at(-1).at-start;
  assert.ok(total>=3000&&total<6000,'ran for '+total+' ms');
});

test('JMeter settings that cannot work stop the run before a request',{timeout:120000,skip},async t=>{
  await Promise.all([
    ['java-path',{requests:['/a']},{'java-path':'/missing/java'},/java/i],
    ['http-defaults',{'http-defaults':'other',requests:['/a']},{},/http-defaults must be standard/],
    ['body-file',{requests:[{url:'/a',method:'POST','body-file':'missing'}]},{},/body-file requires an existing regular file/],
    ['pool',{'concurrent-pool-size':0,requests:['/a']},{},/concurrent-pool-size/],
  ].map(async([name,scenario,settings,message])=>{
    const result=await run(t,{shop:scenario},{settings});
    assert.equal(result.code,1,name+': '+result.text);
    assert.match(result.text,message);
    assert.deepEqual(result.seen,[],name);
  }));
});

// feature: workloadKeys/java-path
test('java-path starts JMeter where JAVA_HOME has no Java',{timeout:120000,skip:skip||!process.env.JAVA_HOME&&'Set JAVA_HOME'},async t=>{
  const env={JAVA_HOME:'/missing'},scenarios={shop:{requests:['/item']}};
  const [found,absent]=await Promise.all([
    run(t,scenarios,{env,settings:{'java-path':join(process.env.JAVA_HOME,'bin/java')}}),
    run(t,scenarios,{env}),
  ]);
  assert.deepEqual([found.code,found.seen.map(call=>call.path)],[0,['/item']],found.text);
  assert.deepEqual([absent.code,absent.seen],[1,[]],absent.text);
});

const plugins=process.env.MINIPERF_JMETER_PLUGINS;
// feature: workloadKeys/plugins-dir
test('plugins-dir supplies the live control plugins without a download',{timeout:120000,skip:skip||!plugins&&'Set MINIPERF_JMETER_PLUGINS to the staged plugin directory'},async t=>{
  const load=dir=>({shop:{iterations:undefined,'hold-for':'2s','live-control':{'max-vus':2,...(dir&&{'plugins-dir':dir})}}});
  const scenarios={shop:{'think-time':'100ms',requests:['/live']}},settings={'downloads-disabled':true,'cache-dir':'empty-cache'};
  const staged=await run(t,scenarios,{load:load(plugins),settings});
  assert.equal(staged.code,0,staged.text);
  assert.ok(staged.seen.length>1);
  const absent=await run(t,scenarios,{load:load(),settings});
  assert.deepEqual([absent.code,absent.seen],[1,[]],absent.text);
  const relative=await run(t,scenarios,{load:load('plugins'),settings});
  assert.deepEqual([relative.code,relative.seen],[1,[]]);
  assert.match(relative.text,/absolute plugins-dir/);
});
