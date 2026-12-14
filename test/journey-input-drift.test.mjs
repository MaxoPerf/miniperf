import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compileJourney,inspectFrozenPlan,runJourney} from '../dist/journey/api.js';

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
    calls.push(text);
    return [{click:{css:'#save'}}];
  }};
  const compile=options=>compileJourney(file,{signal:t.signal,compileProvider,...options});
  const lock=()=>readFileSync(join(root,'shop.lock.yaml'),'utf8');
  return {compile,save,calls,lock,file,root};
}

const stale=/frozen compilation lock (?:is stale|dependency drift)/;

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
    copyFileSync(new URL('../examples/journey/'+name,import.meta.url),join(root,name));
  copyFileSync(new URL('../site/quickstart-lock.yaml',import.meta.url),join(root,'miniperf.lock.yaml'));
  await compileJourney(join(root,'miniperf.yaml'),{signal:t.signal,frozen:true});
});
