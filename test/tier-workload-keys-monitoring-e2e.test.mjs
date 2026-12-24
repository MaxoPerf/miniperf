// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createServer as createTcpServer} from 'node:net';
import {tmpdir,userInfo} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const cli=resolve('dist/cli.js');
const secrets={PROM_TOKEN:'prom-secret',INFLUX_USER:'reader',INFLUX_PASSWORD:'influx-secret',FLUX_TOKEN:'flux-secret',
  ELASTIC_KEY:'elastic-secret',DD_API:'dd-api-secret',DD_APP:'dd-app-secret',DT_TOKEN:'dt-secret',NR_KEY:'nr-secret'};

/** One finished run with a monitoring service. `values` and `gaps` say what each source measured. */
async function monitor(cwd,name,service,grants=[]){
  await writeFile(join(cwd,'input.jtl'),'timeStamp,elapsed,label,responseCode,success\n1000,25,checkout,200,true\n');
  await writeFile(join(cwd,name+'.json'),JSON.stringify({settings:{'artifacts-dir':name},
    execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:{}}],
    services:[{module:'monitoring',replay:true,...service}]}));
  const result=await new Promise(done=>execFile(process.execPath,[cli,'-n',name+'.json',...grants.flatMap(kind=>['--allow-monitor',kind])],
    {cwd,env:{...process.env,HOME:cwd,...secrets},timeout:40000},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
  const text=await readFile(join(cwd,name,'monitor-replay.json'),'utf8').catch(()=>'{"events":[]}');
  const values={},gaps={};
  for(const {sample,gap} of JSON.parse(text).events){
    if(sample)values[sample.source]=sample.value;
    if(gap)gaps[gap.source]=true;
  }
  for(const secret of Object.values(secrets))assert.ok(!(text+result.text).includes(secret),'a credential was printed');
  return {...result,values,gaps};
}
async function folder(t){
  const cwd=await mkdtemp(join(tmpdir(),'workload-monitors-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  return cwd;
}
async function listen(t,server){
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections?.();server.close();});
  return server.address().port;
}

/** Stands in for every query source and keeps the last request of each path. */
async function backends(t){
  const requests={};
  const port=await listen(t,createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const url=new URL(req.url,'http://local'),now=Date.now(),query=url.searchParams.get('query');
    requests[url.pathname+(query==='old'?'#old':'')]={query:Object.fromEntries(url.searchParams),headers:req.headers,body:body&&JSON.parse(body)};
    const vector=value=>({status:'success',data:{resultType:'vector',result:[{metric:{},value:[now/1000-(query==='old'?30:0),String(value)]}]}});
    const replies={
      '/api/v1/query':url.searchParams.has('from')?{status:'ok',series:[{scope:'*',pointlist:[[now-1000,21]]}]}:vector(11),
      '/prometheus/api/v1/query':vector(12),
      '/loki/api/v1/query':vector(13),
      '/query':{results:[{series:[{name:'queue',columns:['time','sample'],values:[[now-1000,14]]}]}]},
      '/shop/_search':{timed_out:false,_shards:{total:1,successful:1,failed:0},hits:{total:{value:7,relation:'eq'}},
        aggregations:{groups:{sum_other_doc_count:0,doc_count_error_upper_bound:0,buckets:[{key:'eu',doc_count:3,latest:{value:now-1000}},{key:'us',doc_count:4,latest:{value:now-1000}}]}}},
      '/api/v2/metrics/query':{result:[{metricId:'cpu',data:[{dimensionMap:{},timestamps:[now-1000],values:[22]}]}]},
      '/graphql':{data:{actor:{account:{nrql:{results:[{beginTimeSeconds:Math.floor(now/1000)-60,endTimeSeconds:Math.floor(now/1000),lag:23}]}}}}},
    };
    if(url.pathname==='/api/v2/query')
      return res.end('#datatype,string,long,dateTime:RFC3339,double,string,string\n,result,table,_time,_value,_field,_measurement\n,_result,0,'+new Date(now-1000).toISOString()+',15,lag,queue\n');
    res.statusCode=replies[url.pathname]?200:404;
    res.end(JSON.stringify(replies[url.pathname]??{}));
  }));
  return {endpoint:'http://127.0.0.1:'+port,requests};
}
/** Accepts the text protocol of the PerfMon ServerAgent and always reports 24. */
const serverAgent=t=>listen(t,createTcpServer(socket=>socket.on('error',()=>{}).on('data',data=>{
  for(const line of String(data).split('\n'))if(line==='test')socket.write('Yep\n');else if(line.startsWith('metrics:')){
    const timer=setInterval(()=>socket.write('24\n'),50);
    socket.write('24\n');
    socket.once('close',()=>clearInterval(timer));
  }
})));
const lag={measurement:'queue',field:'lag'};

// feature: workloadKeys/prometheus workloadKeys/mimir workloadKeys/loki workloadKeys/influxdb workloadKeys/elasticsearch workloadKeys/datadog workloadKeys/dynatrace workloadKeys/new-relic workloadKeys/server-agent
// feature: workloadKeys/token-env workloadKeys/username-env workloadKeys/password-env workloadKeys/api-key-env workloadKeys/query-key-env workloadKeys/time-field workloadKeys/group-by workloadKeys/entity-selector workloadKeys/account-id workloadKeys/max-age
test('one run queries every monitoring source with its own settings',{timeout:60000},async t=>{
  const cwd=await folder(t),{endpoint,requests}=await backends(t),agent=await serverAgent(t);
  const influx1={version:1,dialect:'influxql',database:'shop',query:lag},influx2={version:2,dialect:'flux',org:'shop',bucket:'live',query:lag};
  const sources={
    prometheus:{prom:{query:'lag','token-env':'PROM_TOKEN'},'prom-absent':{query:'lag','token-env':'ABSENT'}},
    mimir:{mimir:{query:'lag',tenant:'shop'}},
    loki:{loki:{query:'lag'},old:{query:'old'},'too-old':{query:'old','max-age':'10s'}},
    influxdb:{influx1:{...influx1,'username-env':'INFLUX_USER','password-env':'INFLUX_PASSWORD'},influx2:{...influx2,'token-env':'FLUX_TOKEN'},
      'user-absent':{...influx1,'username-env':'ABSENT','password-env':'INFLUX_PASSWORD'},'password-absent':{...influx1,'username-env':'INFLUX_USER','password-env':'ABSENT'}},
    elasticsearch:{elastic:{index:'shop','time-field':'seen_at','group-by':'region',reducer:'sum','api-key-env':'ELASTIC_KEY'},'elastic-absent':{index:'shop','api-key-env':'ABSENT'}},
    datadog:{datadog:{query:'max:lag{*}','api-key-env':'DD_API','query-key-env':'DD_APP'},'app-absent':{query:'max:lag{*}','api-key-env':'DD_API','query-key-env':'ABSENT'}},
    dynatrace:{dynatrace:{query:'cpu','entity-selector':'type(HOST)','query-key-env':'DT_TOKEN'}},
    'new-relic':{relic:{query:'SELECT max(lag) FROM Metric','account-id':42,'query-key-env':'NR_KEY'}},
  };
  const service={'server-agent':[{address:'127.0.0.1:'+agent,label:'agent',metrics:['lag']}]},criteria=[{source:'agent',metric:'lag',above:1e6,required:false}];
  for(const [kind,entries] of Object.entries(sources))service[kind]=Object.entries(entries).map(([label,entry])=>{
    criteria.push({source:label,metric:'lag',above:1e6,required:false});
    return {label,metric:'lag',endpoint,interval:'1h',...entry};
  });
  const result=await monitor(cwd,'all',{...service,criteria},Object.keys(sources));
  assert.equal(result.code,0,result.text);
  assert.deepEqual(result.values,{prom:11,mimir:12,loki:13,old:13,influx1:14,influx2:15,elastic:7,datadog:21,dynatrace:22,relic:23,agent:24});
  assert.deepEqual(Object.keys(result.gaps).sort(),['app-absent','elastic-absent','password-absent','prom-absent','too-old','user-absent']);

  const basic='Basic '+Buffer.from('reader:influx-secret').toString('base64');
  for(const [path,header,value] of [
    ['/prometheus/api/v1/query','x-scope-orgid','shop'],['/query','authorization',basic],['/api/v2/query','authorization','Token flux-secret'],
    ['/shop/_search','authorization','ApiKey elastic-secret'],['/api/v1/query','dd-api-key','dd-api-secret'],['/api/v1/query','dd-application-key','dd-app-secret'],
    ['/api/v2/metrics/query','authorization','Api-Token dt-secret'],['/graphql','api-key','nr-secret'],
  ])assert.equal(requests[path].headers[header],value,path+' '+header);
  assert.equal(requests['/graphql'].body.variables.accountId,42);
  assert.equal(requests['/api/v2/metrics/query'].query.entitySelector,'type(HOST)');
  const search=requests['/shop/_search'].body;
  assert.ok(search.query.bool.filter[0].range.seen_at);
  assert.equal(search.aggs.groups.terms.field,'region');

  // Each kind of setting is refused before a query when its value has the wrong shape.
  await Promise.all([
    ['prometheus',{query:'lag','token-env':'not a name'},/credential binding/],['loki',{query:'lag','max-age':'10ms'},/max-age/],
    ['elasticsearch',{index:'shop','time-field':''},/Invalid elasticsearch monitoring settings/],['new-relic',{query:'SELECT 1','account-id':0,'query-key-env':'NR_KEY'},/account-id/],
  ].map(async([kind,entry,message])=>{
    const refused=await monitor(cwd,'refused-'+kind,{[kind]:[{label:'x',metric:'lag',endpoint,...entry}],criteria:[{source:'x',metric:'lag',above:1}]},[kind]);
    assert.equal(refused.code,1,refused.text);
    assert.match(refused.text,message);
  }));
});

// feature: workloadKeys/at-least workloadKeys/at-most workloadKeys/max-gap
test('inclusive bounds and the longest gap decide the verdict',{timeout:60000},async t=>{
  const cwd=await folder(t),{endpoint}=await backends(t);
  const prometheus=[{label:'queue',metric:'lag',endpoint,query:'lag',interval:'1h'}];
  const verdict=async(name,rule)=>{
    const {code,text}=await monitor(cwd,name,{prometheus,criteria:[{source:'queue',metric:'lag',...rule}]});
    assert.ok([0,3].includes(code),text);
    return {failed:code===3,text};
  };
  const [atLeast,below,atMost,above,near,far]=await Promise.all([
    verdict('at-least',{'at-least':11}),verdict('over',{'at-least':12}),verdict('at-most',{'at-most':11}),verdict('under',{'at-most':10}),
    verdict('gap',{above:100,'max-gap':'1ms'}),verdict('no-gap',{above:100,'max-gap':'1h'}),
  ]);
  assert.deepEqual([atLeast,below,atMost,above,near,far].map(item=>item.failed),[true,false,true,false,true,false]);
  assert.match(atLeast.text,/queue\.lag >= 11: observed 11/);
  assert.match(near.text,/evidence unavailable/);
  const invalid=await monitor(cwd,'invalid',{prometheus,criteria:[{source:'queue',metric:'lag','at-least':1,'at-most':2}]});
  assert.equal(invalid.code,1);
  assert.match(invalid.text,/exactly one|one trigger/);
});

// feature: workloadKeys/ssh workloadKeys/known-hosts
test('an SSH monitor reads a real server only when its host key is known',
  {timeout:60000,skip:(process.platform!=='linux'||!existsSync('/usr/sbin/sshd'))&&'needs /usr/sbin/sshd'},async t=>{
  // The server refuses keys below a world-writable ancestor such as /tmp.
  const user=userInfo(),keys=await mkdtemp(join(user.homedir,'.mp-ssh-'));
  t.after(()=>rm(keys,{recursive:true,force:true}));
  const [hostKey,otherKey,identity]=['host','other','reader'].map(name=>{
    execFileSync('/usr/bin/ssh-keygen',['-q','-N','','-t','ed25519','-f',join(keys,name)]);
    return join(keys,name);
  });
  const reserved=createTcpServer(),port=await new Promise(done=>reserved.listen(0,'127.0.0.1',()=>{const {port}=reserved.address();reserved.close(()=>done(port));}));
  await writeFile(join(keys,'sshd.conf'),['ListenAddress 127.0.0.1','Port '+port,'PidFile '+join(keys,'pid'),'HostKey '+hostKey,'AuthenticationMethods publickey',
    'AuthorizedKeysFile '+identity+'.pub','PasswordAuthentication no','PermitRootLogin prohibit-password','UsePAM no',''].join('\n'));
  const daemon=spawn('/usr/sbin/sshd',['-D','-e','-f',join(keys,'sshd.conf')]);
  t.after(()=>daemon.kill());
  let log='';
  daemon.stderr.on('data',chunk=>{log+=chunk;});
  for(let i=0;i<200&&!log.includes('Server listening');i++)await delay(20);
  assert.match(log,/Server listening/);
  for(const [file,key] of [['right',hostKey],['wrong',otherKey]])
    await writeFile(join(keys,file),`[127.0.0.1]:${port} `+await readFile(key+'.pub','utf8'));
  const source=file=>({label:file,metric:'lag',host:'127.0.0.1',port,user:user.username,identity,'known-hosts':join(keys,file),command:['/usr/bin/printf','42'],interval:'1h'});
  const service={ssh:['right','wrong'].map(source),criteria:['right','wrong'].map(label=>({source:label,metric:'lag',above:100}))};
  const cwd=await folder(t),result=await monitor(cwd,'ssh',service,['ssh']);
  assert.equal(result.code,3,result.text);
  assert.deepEqual([result.values,Object.keys(result.gaps)],[{right:42},['wrong']]);
  const denied=await monitor(cwd,'denied',service);
  assert.equal(denied.code,1,denied.text);
  assert.match(denied.text,/allow-monitor/);
});
