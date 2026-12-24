// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compileJourney,inspectFrozenPlan,runJourney} from '../dist/journey/api.js';
// The earlier-steps block is context; these tests pin the instruction itself.
const bare=text=>{
  if(!text.startsWith('Earlier steps in this scenario.'))return text;
  const lines=text.split('\n');
  let i=1;
  while(i<lines.length&&/ => \[/.test(lines[i]))i++;
  return lines.slice(i).join('\n');
};

function setup(t,project){
  const root=mkdtempSync(join(tmpdir(),'input-drift-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  const save=()=>writeFileSync(file,JSON.stringify(project));
  save();
  writeFileSync(join(root,'audit.mjs'),'throw Error("hooks must not run")');
  writeFileSync(join(root,'ping.yaml'),'steps: [{request: {url: "${url}/ping"}}]');
  const calls=[];
  const compileProvider={compile:async text=>{
    calls.push(bare(text));
    return [{click:{css:'#save'}}];
  }};
  const compile=options=>compileJourney(file,{signal:t.signal,compileProvider,...options});
  const lock=()=>readFileSync(join(root,'shop.lock.yaml'),'utf8');
  return {compile,save,calls,lock,file,root};
}

const stale=/frozen compilation lock (?:is stale|dependency drift)/;

// feature: cliFlags/changed
for(const [name,change] of Object.entries({
  config:p=>p.config.base='https://example.test/b',
  'parent profile':p=>p.profiles.shared.base='https://example.test/b',
  'profile inheritance':p=>delete p.profiles.live.extends,
  'project variable':p=>p.variables.origin='https://example.test/b',
  'scenario variable':p=>p.scenarios.shop.variables.url='https://example.test/b',
  'project header':p=>p.headers['X-Team']='two',
  'scenario header':p=>p.scenarios.shop.headers['X-Local']='two',
  'project hook':p=>p.hooks.beforeRun[0].call='audit.two',
  'scenario hook':p=>p.scenarios.shop.hooks.before[0].with.tag='two',
  'browser override':p=>p.scenarios.shop.browser.timeout='5s',
  'inline dataset':p=>p.datasets.items.rows[0].sku='two',
})){
  test('frozen replay rejects changed '+name+' before execution and --changed refreshes actions',async t=>{
    const project={
      config:{base:'https://example.test/a'},profiles:{shared:{base:'https://example.test/shared'},live:{extends:'shared'}},
      variables:{origin:'${config.base}'},headers:{'X-Team':'one'},tools:{audit:'audit.mjs'},
      hooks:{beforeRun:[{call:'audit.one'}]},datasets:{items:{rows:[{sku:'one'}]}},
      execution:[{scenario:'shop'}],scenarios:{shop:{
        headers:{'X-Local':'one'},hooks:{before:[{call:'audit.one',with:{tag:'one'}}]},
        variables:{url:'${origin}'},browser:{timeout:'4s'},steps:[{use:'./ping.yaml',with:{url:'${url}'}},{ai:'Choose item'}]
      }}
    };
    const {compile,save,calls,lock,file,root}=setup(t,project);
    await compile();
    await inspectFrozenPlan(file,t.signal);
    const original=lock();
    change(project);
    save();
    await assert.rejects(inspectFrozenPlan(file,t.signal),stale);
    await assert.rejects(runJourney(file,{frozen:true,directory:join(root,'out'),signal:t.signal}),stale);
    assert.equal(lock(),original);
    await compile({changed:true});
    assert.deepEqual(calls,['Choose item','Choose item']);
    await compile({frozen:true});
  });
}

test('only the first dependent step and its suffix need new inference',async t=>{
  const project={
    config:{base:'one',unrelated:1},profiles:{sandbox:{unrelated:2}},
    variables:{origin:'${config.base}',unused:'ignored'},
    scenarios:{
      shop:{steps:[{ai:'Choose home'},{transaction:'Item',steps:[
        {request:{url:'${origin}/ping'}},{ai:'Choose item'}
      ]},{ai:'Check cart'}]},
      other:{variables:{origin:'local'},steps:[{go:'${origin}'},{ai:'Choose offer'}]}
    }
  };
  const {compile,save,calls,lock}=setup(t,project);
  await compile();
  const original=lock();
  calls.length=0;
  project.config.unrelated++;
  project.profiles.sandbox.unrelated++;
  project.variables.unused='edited';
  save();
  await compile({frozen:true});
  assert.equal(lock(),original);
  project.config.base='two';
  save();
  await compile({scenario:'other',frozen:true});
  await assert.rejects(compile({frozen:true}),stale);
  await compile({changed:true});
  assert.deepEqual(calls,['Choose item','Check cart']);
  await compile({frozen:true});
});

test('named credentials and environment variables stay late-bound and private',async t=>{
  const project={config:{target:'${env.SITE}'},headers:{'X-Key':'${secret.ACCESS}'},
    scenarios:{shop:{steps:[{go:'${config.target}'},{ai:'Choose item'}]}}};
  const {compile,save,lock}=setup(t,project);
  await compile({env:{SITE:'example-one'},secrets:{ACCESS:'dummy-one'}});
  const original=lock();
  await compile({frozen:true,env:{SITE:'example-two'},secrets:{ACCESS:'dummy-two'}});
  assert.equal(lock(),original);
  assert.doesNotMatch(original,/ACCESS|SITE|example-one|dummy-one/);
  project.config.target='${env.ALTERNATE}';
  save();
  await assert.rejects(compile({frozen:true}),stale);
});

for(const [name,step] of Object.entries({
  condition:{if:'feature == true',then:[{assert:true}]},
  script:{scriptEval:{code:'return vars.feature',vars:{read:['feature']}}},
  hook:{assert:true,hooks:{before:[{call:'audit.one',with:{tag:'${feature}'}}]}},
  user:{go:'${user.base}'},
  shared:{go:'${shared.base}'},
})){
  test('tracks implicit and nested variable reads in '+name,async t=>{
    const project={tools:{audit:'audit.mjs'},variables:{feature:true,user:{base:'${feature}'},shared:{base:'${config.flag}'}},
      config:{flag:true},scenarios:{shop:{steps:[step,{ai:'Choose item'}]}}};
    const {compile,save}=setup(t,project);
    await compile();
    if(name==='shared')project.config.flag=false;
    else project.variables.feature=false;
    save();
    await assert.rejects(compile({frozen:true}),stale);
  });
}

test('frozen HTTP flow stops before changed target or headers reach the server',async t=>{
  const traffic=[];
  const server=createServer((req,res)=>{traffic.push([req.url,req.headers['x-team']]);res.end('ok');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const project={config:{origin:base+'/a'},headers:{'X-Team':'one'},
    scenarios:{shop:{steps:[{use:'./ping.yaml',with:{url:'${config.origin}'}}]}}};
  const {compile,save,file,root}=setup(t,project);
  const run=name=>runJourney(file,{frozen:true,directory:join(root,name),signal:t.signal});
  await compile();
  await run('original');
  project.config.origin=base+'/b';
  save();
  await assert.rejects(run('target'),stale);
  project.config.origin=base+'/a';
  project.headers['X-Team']='two';
  save();
  await assert.rejects(run('header'),stale);
  assert.deepEqual(traffic,[['/a/ping','one']]);
});

test('a runtime assertion cannot switch from HTTP to visual evidence unnoticed',async t=>{
  const project={execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {request:{url:'https://example.test'}},
    {ai:{mode:'runtime',action:'assert',instruction:'Check the cart total'}}
  ]}}};
  const {compile,save}=setup(t,project);
  await compile();
  project.execution[0].executor='browser';
  save();
  await assert.rejects(compile({frozen:true}),stale);
});

test('the published quickstart lock replays the current project and lookup flow',async t=>{
  const root=mkdtempSync(join(tmpdir(),'quickstart-lock-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const name of ['miniperf.yaml','lookup.yaml','catalog.mjs'])
    copyFileSync(new URL('../examples/api/journey/'+name,import.meta.url),join(root,name));
  copyFileSync(new URL('../site/quickstart-lock.yaml',import.meta.url),join(root,'miniperf.lock.yaml'));
  await compileJourney(join(root,'miniperf.yaml'),{signal:t.signal,frozen:true});
});

for(const [from,to] of [['http','browser'],['browser','http'],['journey','http'],['http','journey']]){
  test('provider-deferred evidence stays bound from '+from+' to '+to,async t=>{
    let traffic=0,calls=0;
    const server=createServer((_req,res)=>{traffic++;res.end('ok');});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const row={scenario:'shop',executor:from};
    const project={execution:[row],scenarios:{shop:{steps:[{transaction:'Total',steps:[
      {request:{url:'http://127.0.0.1:'+server.address().port}},{ai:'Check the cart total'}
    ]}]}}};
    const {save,file,compile,lock,root}=setup(t,project);
    const compileProvider={compile:async()=>{calls++;return [{runtime:'assert'}];}};
    await compile({compileProvider});
    const original=lock();
    const inspected=await inspectFrozenPlan(file,t.signal);
    assert.equal(inspected.executions[0].runtimeSteps[0].stepId.startsWith('mp-api-'),from==='http');
    await compile({compileProvider,frozen:true});
    row.executor=to;
    save();
    await assert.rejects(inspectFrozenPlan(file,t.signal),stale);
    await assert.rejects(compile({compileProvider,frozen:true}),stale);
    await assert.rejects(runJourney(file,{frozen:true,signal:t.signal,directory:join(root,'out')}),stale);
    assert.equal(traffic,0);
    assert.equal(calls,1);
    assert.equal(lock(),original);
    await compile({changed:true,compileProvider});
    assert.equal(calls,2);
    await inspectFrozenPlan(file,t.signal);
  });
}

for(const scope of ['user','shared','ordinary','config']){
  test(scope+' dependencies follow the referenced path through aliases and whole-object reads',async t=>{
    const values={one:{value:'first',unused:1},two:'second'};
    const project={variables:{alias:'${'+scope+'}',first:'${alias.one.value}'},scenarios:{
      first:{steps:[{ai:'Before'},{go:'${first}'},{ai:'First'}]},
      second:{steps:[{go:'${'+scope+'.two}'},{ai:'Second'}]},
      all:{steps:[{request:{url:'https://example.test',json:'${'+scope+'}'}},{ai:'All'}]}
    }};
    if(scope==='config')project.config=values;
    else project.variables[scope]=values;
    const {save,compile,calls}=setup(t,project);
    await compile();
    calls.length=0;
    values.one.unused++;
    save();
    await compile({scenario:'first',frozen:true});
    await compile({scenario:'second',frozen:true});
    await assert.rejects(compile({scenario:'all',frozen:true}),stale);
    await compile({changed:true});
    assert.deepEqual(calls,['All']);
    calls.length=0;
    values.one.value='changed';
    save();
    await compile({scenario:'second',frozen:true});
    await assert.rejects(compile({scenario:'first',frozen:true}),stale);
    await compile({changed:true});
    assert.deepEqual(calls,['First','All']);
    await compile({frozen:true});
  });
}

for(const layer of ['project','scenario','both']){
  test('whole-map '+layer+' header templates resolve before case-insensitive overrides',async t=>{
    const traffic=[];
    const server=createServer((req,res)=>{traffic.push([req.headers['x-team'],req.headers['x-base'],req.headers['x-key']]);res.end('ok');});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const defaults={'X-Team':'default','X-Base':'a'};
    const local={'x-TEAM':'local','X-Key':'${secret.ACCESS}'};
    const project={config:{},headers:defaults,scenarios:{shop:{headers:local,steps:[
      {request:{url:'http://127.0.0.1:'+server.address().port}}
    ]}}};
    if(layer!=='scenario'){
      project.config.defaultHeaders=defaults;
      project.headers='${config.defaultHeaders}';
    }
    if(layer!=='project'){
      project.config.localHeaders=local;
      project.scenarios.shop.headers='${config.localHeaders}';
    }
    const {save,compile,lock,file,root}=setup(t,project);
    const run=name=>runJourney(file,{frozen:true,directory:join(root,name),signal:t.signal,secrets:{ACCESS:name}});
    await compile();
    await run('private-one');
    await run('private-two');
    assert.doesNotMatch(lock(),/ACCESS|private-one|private-two/);
    project.config.unrelated='edited';
    save();
    await compile({frozen:true});
    if(layer==='scenario')local['x-TEAM']='changed';
    else defaults['X-Base']='changed';
    save();
    await assert.rejects(inspectFrozenPlan(file,t.signal),stale);
    await assert.rejects(run('stale'),stale);
    assert.deepEqual(traffic,[['local','a','private-one'],['local','a','private-two']]);
  });
}

test('literal header overrides discard shadowed defaults and reject invalid layers',async t=>{
  const project={headers:{'X-team':'one'},scenarios:{shop:{headers:{'x-Team':'two'},steps:[{ai:'Choose cart'}]}}};
  const {compile,save,calls}=setup(t,project);
  await compile();
  project.headers['X-team']='ignored';
  save();
  await compile({frozen:true});
  for(const headers of [false,[],'invalid','prefix ${config.headers}','$${config.headers}']){
    project.headers=headers;
    save();
    await assert.rejects(compile(),/headers must be a mapping/);
  }
  assert.deepEqual(calls,['Choose cart']);
});

test('switching deterministic actions between executors keeps the reviewed lock',async t=>{
  const row={scenario:'shop',executor:'http'};
  const {compile,save,lock,calls}=setup(t,{execution:[row],scenarios:{shop:{steps:[{ai:'Click CSS #save'}]}}});
  await compile();
  const original=lock();
  assert.deepEqual(calls,['Click CSS #save']);
  row.executor='browser';
  save();
  await compile({frozen:true});
  assert.equal(lock(),original);
  assert.deepEqual(calls,['Click CSS #save']);
});

test('static shared operations read only their named defaults and dynamic names stay conservative',async t=>{
  const shared={first:1,second:2};
  const {compile,save,calls}=setup(t,{variables:{shared,counter:'first'},scenarios:{
    increment:{steps:[{increment:{name:'first'}},{ai:'Increment'}]},
    wait:{steps:[{await:{variable:'shared.second'}},{ai:'Wait'}]},
    dynamic:{steps:[{increment:{name:'${counter}'}},{ai:'Dynamic'}]}
  }});
  await compile();
  calls.length=0;
  shared.second++;
  save();
  await compile({scenario:'increment',frozen:true});
  await compile({changed:true});
  assert.deepEqual(calls,['Wait','Dynamic']);
  calls.length=0;
  shared.first++;
  save();
  await compile({scenario:'wait',frozen:true});
  await compile({changed:true});
  assert.deepEqual(calls,['Increment','Dynamic']);
});

test('nested reads distinguish an object alias from an identical expression at a leaf',async t=>{
  const variables={source:{value:'one'},alias:'${source}'};
  const {compile,save}=setup(t,{variables,scenarios:{shop:{steps:[
    {assert:{actual:'${source}',equals:{value:'${source.value}'}}},
    {request:{url:'https://example.test',json:'${alias.value}'}},{ai:'Choose cart'}
  ]}}});
  await compile();
  variables.alias={value:'${source}'};
  save();
  await assert.rejects(compile({frozen:true}),stale);
});

test('expanding cyclic alias paths fail before inference',async t=>{
  const {compile,calls}=setup(t,{variables:{alias:'${alias.next}'},
    scenarios:{shop:{steps:[{go:'${alias.url}'},{ai:'Choose cart'}]}}});
  await assert.rejects(compile(),/Variable path exceeds/);
  assert.deepEqual(calls,[]);
});

for(const layer of ['literal','project','scenario','both','alias']){
  for(const override of ['local',null]){
    test(layer+' headers only invalidate effective readers with '+(override??'null removal'),async t=>{
      const defaults={'X-Team':'${config.team}','X-Base':'a'};
      const local={'x-TEAM':override};
      const project={
        config:{team:'one',maps:{defaults,local}},variables:{maps:'${config.maps}',base:'${maps.defaults}'},
        headers:layer==='alias'?'${base}':['project','both'].includes(layer)?'${config.maps.defaults}':defaults,
        scenarios:{
          custom:{headers:layer==='alias'?'${maps.local}':['scenario','both'].includes(layer)?'${config.maps.local}':local,steps:[{ai:'Custom'}]},
          inherited:{steps:[{ai:'Inherited'}]}
        }
      };
      const {compile,save,calls}=setup(t,project);
      await compile();
      async function change(edit,expected){
        calls.length=0;
        edit();
        save();
        for(const [scenario,label] of [['custom','Custom'],['inherited','Inherited']]){
          const check=compile({scenario,frozen:true});
          if(expected.includes(label))await assert.rejects(check,stale);
          else await check;
        }
        await compile({changed:true});
        assert.deepEqual(calls,expected);
        await compile({frozen:true});
      }
      await change(()=>project.config.team='two',['Inherited']);
      await change(()=>defaults['X-Team']='three',['Inherited']);
      await change(()=>delete defaults['X-Team'],['Inherited']);
      await change(()=>defaults['x-team']='four',['Inherited']);
      await change(()=>defaults['X-Base']='b',['Custom','Inherited']);
      await change(()=>delete local['x-TEAM'],['Custom']);
      await change(()=>defaults['x-team']='five',['Custom','Inherited']);
      await change(()=>defaults['x-team']='five',[]);
    });
  }
}

test('each profile merges its own aliases before tracking references in surviving headers',async t=>{
  const project={
    config:{team:'one',defaults:{'X-Team':'${config.team}'},local:{'x-team':null}},
    profiles:{parent:{team:'parent',local:{}},child:{extends:'parent',local:{'X-TEAM':'fixed'}}},
    headers:'${config.defaults}',scenarios:{shop:{headers:'${config.local}',steps:[{ai:'Shop'}]}}
  };
  const {compile,save,calls}=setup(t,project);
  await compile();
  project.config.team='two';
  project.profiles.child.team='ignored';
  save();
  await compile({frozen:true});
  project.profiles.parent.team='changed';
  save();
  await assert.rejects(compile({frozen:true}),stale);
  await compile({changed:true});
  assert.deepEqual(calls,['Shop','Shop']);
  project.profiles.child.local={};
  save();
  await assert.rejects(compile({frozen:true}),stale);
});

test('unknown runtime header maps cannot hide authored defaults',async t=>{
  const project={headers:{'X-Team':'a'},variables:{local:'${data.row.headers}'},
    scenarios:{shop:{headers:'${local}',steps:[{ai:'Shop'}]}}};
  const {compile,save}=setup(t,project);
  await compile();
  project.headers['X-Team']='b';
  save();
  await assert.rejects(compile({frozen:true}),stale);
});

for(const save of ['local','other']){
  test('saving into '+save+' only exposes defaults when the write can replace the override',async t=>{
    const project={headers:{'X-Team':'a'},variables:{local:{'x-team':null}},
      scenarios:{shop:{headers:'${local}',steps:[
        {request:{url:'https://example.test'},save},{ai:'Shop'}
      ]}}};
    const {compile,save:write,calls}=setup(t,project);
    await compile();
    project.headers['X-Team']='b';
    write();
    if(save==='local')await assert.rejects(compile({frozen:true}),stale);
    else await compile({frozen:true});
    await compile({changed:true});
    assert.equal(calls.length,save==='local'?2:1);
  });
}

// A write can expose a default only by replacing the scenario map or an
// ancestor. Exercise both layers independently, including alias suffixes.
for(const override of ['fixed',null]){
  for(const [save,exposed] of Object.entries({
    'ctx.response':false,'ctx.headersExtra':false,'ctx.headers.other':false,
    'ctx.headers':true,ctx:true,'source.headers':false,'source.response':false,
    defaults:false
  })){
    test('header override '+override+' with a write to '+save,async t=>{
      const defaults={'X-Team':'${config.team}','X-Base':'a'};
      const project={config:{team:'a'},profiles:{test:{team:'p'}},
        variables:{defaults,ctx:'${source}',source:{headers:{'x-team':override}}},
        headers:'${defaults}',scenarios:{shop:{headers:save==='defaults'?{'x-team':override}:'${ctx.headers}',
          steps:[{ai:'Shop'},{request:{url:'https://example.test'},save}]}}};
      const {compile,save:write,calls,lock}=setup(t,project);
      await compile();
      async function change(edit,staleExpected){
        const original=lock();
        calls.length=0;
        edit();
        write();
        if(staleExpected)await assert.rejects(compile({frozen:true}),stale);
        else await compile({frozen:true});
        assert.equal(lock(),original);
        await compile({changed:true});
        assert.deepEqual(calls,staleExpected?['Shop']:[]);
      }
      await change(()=>project.profiles.test.team='q',exposed);
      await change(()=>defaults['X-Team']='b',exposed);
      await change(()=>delete defaults['X-Team'],exposed);
      await change(()=>defaults['X-Base']='b',true);
      await change(()=>defaults['X-Base']='b',false);
    });
  }
}

// A published map is read again when ordinary defaults are initialized for
// the next iteration. A stale lock previously let the second request change.
for(const override of ['fixed',null]){
  test('a shared alias can expose an inherited header after '+override,async t=>{
    const traffic=[];
    const server=createServer((req,res)=>{traffic.push(req.headers['x-team']);res.end('ok');});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const project={execution:[{scenario:'shop',iterations:2}],
      headers:{'X-Team':'one'},variables:{local:'${via}',via:'${shared.defaults}',shared:{defaults:{'x-team':override}}},
      scenarios:{shop:{headers:'${local}',steps:[
        {request:{url:'http://127.0.0.1:'+server.address().port}},{publish:{name:'defaults',value:{}}}
      ]}}};
    const {save,compile,file,root,lock}=setup(t,project);
    const run=name=>runJourney(file,{frozen:true,signal:t.signal,directory:join(root,name)});
    await compile();
    const original=lock();
    await run('before');
    assert.deepEqual(traffic,[override??undefined,'one']);
    project.headers['X-Team']='two';
    save();
    await assert.rejects(inspectFrozenPlan(file,t.signal),stale);
    await assert.rejects(run('stale'),stale);
    assert.deepEqual(traffic,[override??undefined,'one']);
    assert.equal(lock(),original);
    await compile({changed:true});
    await run('after');
    assert.deepEqual(traffic,[override??undefined,'one',override??undefined,'two']);
  });
}

for(const name of ['shared.defaults','other','${key}']){
  test('a separate scenario publishing '+name+' affects only potential header readers',async t=>{
    const project={headers:{'X-Team':'one'},variables:{key:'defaults',shared:{defaults:{'x-team':'fixed'}},local:'${shared}'},
      scenarios:{shop:{headers:'${local.defaults}',steps:[{ai:'Shop'}]},writer:{steps:[{publish:{name,value:{}}}]}}};
    const {compile,save,calls}=setup(t,project);
    await compile();
    await compile({scenario:'shop',frozen:true});
    project.headers['X-Team']='two';
    save();
    const check=compile({scenario:'shop',frozen:true});
    if(name==='other')await check;
    else await assert.rejects(check,stale);
    await compile({changed:true});
    assert.deepEqual(calls,name==='other'?['Shop']:['Shop','Shop']);
  });
}

for(const name of ['defaults','other']){
  test('selected replay accounts for shared writes inside another flow to '+name,async t=>{
    const project={headers:{'X-Team':'one'},variables:{shared:{defaults:{'x-team':'fixed'}}},
      scenarios:{shop:{headers:'${shared.defaults}',steps:[{ai:'Shop'}]},writer:{steps:[{use:'./writer.yaml'}]}}};
    const {root,compile,save}=setup(t,project);
    writeFileSync(join(root,'writer.yaml'),JSON.stringify({steps:[{publish:{name,value:{}}}]}));
    await compile();
    await compile({scenario:'shop',frozen:true});
    project.headers['X-Team']='two';
    save();
    const check=compile({scenario:'shop',frozen:true});
    if(name==='other')await check;
    else await assert.rejects(check,stale);
  });
}

test('removing an equal override exposes a replaceable inherited map',async t=>{
  const project={headers:'${defaults}',variables:{defaults:{'X-Team':'fixed'}},
    scenarios:{shop:{headers:{'x-team':'fixed'},steps:[
      {request:{url:'https://example.test'},save:'defaults'},{ai:'Shop'}
    ]}}};
  const {compile,save}=setup(t,project);
  await compile();
  delete project.scenarios.shop.headers['x-team'];
  save();
  await assert.rejects(compile({frozen:true}),stale);
});

async function headerProbe(t,makeProject){
  const traffic=[];
  const server=createServer((req,res)=>{traffic.push(req.headers['x-team']);res.end('{}');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const project=makeProject('http://127.0.0.1:'+server.address().port);
  const {compile,save,file,root}=setup(t,project);
  const run=name=>runJourney(file,{frozen:true,signal:t.signal,directory:join(root,name)});
  await compile();
  await run('before');
  const before=traffic.splice(0);
  return async (edit,expected,after)=>{
    assert.deepEqual(before,expected);
    edit(project);
    save();
    if(after){
      await assert.rejects(run('stale'),stale);
      assert.deepEqual(traffic,[]);
    }
    if(after)await compile({changed:true});
    await run('after');
    assert.deepEqual(traffic,after??expected);
  };
}

test('ordinary aliases snapshot before writes even when variables persist',async t=>{
  const check=await headerProbe(t,url=>({
    variablesLifetime:'virtualUser',execution:[{scenario:'shop',iterations:2}],
    headers:{'X-Team':'one'},variables:{source:{headers:{'x-team':'fixed'}},ctx:'${source}',shared:{empty:{}}},
    scenarios:{shop:{headers:'${ctx.headers}',steps:[
      {await:{variable:'empty'},save:'source.headers'},{request:{url}}
    ]}}
  }));
  await check(p=>p.headers['X-Team']='two',['fixed','fixed']);
});

for(const request of ['${config.req}',{url:'${config.req.url}',extract:'${kit}'},{url:'${config.req.url}',extractJsonpath:'${kit}'}]){
  test('static extractor destinations in '+JSON.stringify(request)+' respect header overrides',async t=>{
    const check=await headerProbe(t,url=>({
      headers:{'X-Team':'one'},config:{req:{url}},variables:{kit:{other:{header:'date'}},local:{'x-team':'fixed'}},
      scenarios:{shop:{headers:'${local}',steps:[{request}]}}
    }));
    await check(p=>p.headers['X-Team']='two',['fixed']);
  });
}

for(const destination of ['local','other']){
  test('profile-specific request aliases extract into '+destination,async t=>{
    const project={headers:{'X-Team':'one'},config:{req:{url:'https://example.test'}},
      profiles:{live:{req:{url:'https://example.test',extract:{[destination]:{jsonpath:'$.value'}}}}},
      variables:{local:{'x-team':'fixed'},req:'${config.req}'},
      scenarios:{shop:{headers:'${local}',steps:[{request:'${req}'},{ai:'Shop'}]}}};
    const {compile,save,calls}=setup(t,project);
    await compile();
    project.headers['X-Team']='two';
    save();
    const check=compile({frozen:true});
    if(destination==='local')await assert.rejects(check,stale);
    else await check;
    await compile({changed:true});
    assert.equal(calls.length,destination==='local'?2:1);
  });
}

for(const key of ['X-Team','x-TEAM','X-Team-Other']){
  test('removing an equal override after writing inherited '+key,async t=>{
    const check=await headerProbe(t,url=>({
      headers:'${defaults}',variables:{defaults:{'X-Team':'fixed'},shared:{value:'modified'}},
      scenarios:{shop:{headers:{'x-team':'fixed'},steps:[
        {await:{variable:'value'},save:'defaults.'+key},{request:{url}}
      ]}}
    }));
    await check(p=>delete p.scenarios.shop.headers['x-team'],['fixed'],key==='X-Team-Other'?undefined:['modified']);
  });
}

for(const source of ['defaults','copy']){
  for(const name of ['defaults','copy','other']){
    test('shared.'+source+' after publishing '+name,async t=>{
      const check=await headerProbe(t,url=>({
        execution:[{scenario:'shop',iterations:2}],
        headers:{'X-Team':'one'},variables:{shared:{defaults:{'x-team':'fixed'},copy:'${shared.defaults}'}},
        scenarios:{shop:{headers:'${shared.'+source+'}',steps:[{request:{url}},{publish:{name,value:{}}}]}}
      }));
      await check(p=>p.headers['X-Team']='two',source===name?['fixed','one']:['fixed','fixed'],source===name?['fixed','two']:undefined);
    });
  }
}

test('identical expressions in a snapshot and a live header can read different values',async t=>{
  const check=await headerProbe(t,url=>({
    headers:'${defaults}',variables:{defaults:{'X-Team':'${team}'},team:'initial',shared:{value:'modified'}},
    scenarios:{shop:{headers:{'x-team':'${team}'},steps:[
      {await:{variable:'value'},save:'team'},{request:{url}}
    ]}}
  }));
  await check(p=>delete p.scenarios.shop.headers['x-team'],['modified'],['initial']);
});

test('a replaced extractor alias may uncover a default on a later request',async t=>{
  const check=await headerProbe(t,url=>({
    headers:{'X-Team':'one'},variables:{local:{'x-team':'fixed'},kit:{other:{header:'date'}},
      shared:{replacement:{local:{jsonpath:'$.missing',default:{}}}}},
    scenarios:{shop:{headers:'${local}',steps:[
      {await:{variable:'replacement'},save:'kit'},{request:{url,extract:'${kit}'}},{request:{url}}
    ]}}
  }));
  await check(p=>p.headers['X-Team']='two',['fixed','one'],['fixed','two']);
});

test('shared clones retain dependencies on authored source values',async t=>{
  const check=await headerProbe(t,url=>({
    variables:{shared:{defaults:{'X-Team':'one'},copy:'${shared.defaults}'}},
    scenarios:{shop:{headers:'${shared.copy}',steps:[{publish:{name:'defaults',value:{}}},{request:{url}}]}}
  }));
  await check(p=>p.variables.shared.defaults['X-Team']='two',['one'],['two']);
});

for(const shadowed of [true,false]){
  test('case-sensitive writes to duplicate keys in a '+(shadowed?'shadowed':'visible')+' map',async t=>{
    const check=await headerProbe(t,url=>({
      headers:'${defaults}',variables:{defaults:{'X-Team':'fixed','x-team':'fixed'},shared:{value:'modified'}},
      scenarios:{shop:{headers:shadowed?{'x-team':'local'}:{},steps:[
        {await:{variable:'value'},save:'defaults.X-Team'},{request:{url}}
      ]}}
    }));
    await check(p=>delete p.variables.defaults['x-team'],[shadowed?'local':'fixed'],shadowed?undefined:['modified']);
  });
}

// A user default is resolved once per user. The same expression in the scenario
// layer is resolved for every iteration.
for(const [name,variables] of Object.entries({
  direct:{user:{defaults:{'X-Team':'visit-${iteration.id}'}}},
  indirect:{team:'visit-${iteration.id}',user:{defaults:{'X-Team':'${team}'}}},
})){
  test('removing an identical '+name+' per-iteration override cannot replay under the old lock',async t=>{
    const value=name==='direct'?'visit-${iteration.id}':'${team}';
    const check=await headerProbe(t,url=>({
      execution:[{scenario:'shop',iterations:2}],headers:'${user.defaults}',variables,
      scenarios:{shop:{headers:{'x-team':value},steps:[{request:{url}}]}}
    }));
    await check(p=>delete p.scenarios.shop.headers['x-team'],['visit-1','visit-2'],['visit-1','visit-1']);
  });
}
