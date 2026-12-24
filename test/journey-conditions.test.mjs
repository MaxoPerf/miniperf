// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {condition} from '../dist/journey/conditions.js';
import {executeProject} from '../dist/journey/engine.js';
import {readProject} from '../dist/journey/project.js';

test('strict comparisons and Boolean precedence use typed references and short circuit', () => {
  const values={price:10,stock:{quantity:2},name:'red dress',active:true,absent:null};
  for (const expression of [
    'price > 0', 'stock.quantity >= 2 && stock.quantity < 3',
    'name == "red dress"', "name === 'red dress'", 'absent == null',
    'active || missing', 'false && missing || active', '!(price <= -1.02e2 || !active)',
    '${stock.quantity} != 0'
  ]) assert.equal(condition({expression})(values),true,expression);
  assert.equal(condition('price == "10"')(values),false);
  assert.equal(condition({actual:'${stock.quantity}',gt:1})(values),true);
  assert.equal(condition({actual:'${name}',contains:'dress'})(values),true);
  assert.equal(condition({actual:'${stock}',equals:{quantity:2}})(values),true);
  assert.equal(condition({actual:[1,2],contains:'2'})(values),false);
  assert.equal(condition(false)(values),false);
});

test('rejects executable text, unsafe names, ambiguity and non-boolean output', () => {
  for (const value of ['process.exit()', 'name.constructor', '1 || true', '1 + 1 == 2', 'x == 0; true',
    '1 < "2"', 'missing', '"true"', {actual:2,gt:1,lt:3}, {expression:'true',ignore:true}, null]) {
    assert.throws(()=>condition(value)({name:{}}));
  }
  assert.throws(()=>condition('${untrusted}')({untrusted:'true || other'}),/boolean/);
  assert.equal(condition('untrusted == "x"')({untrusted:'x" || true || "x'}),false);
});

async function fixture(t,steps,variables={},concurrency=1,signal=new AbortController().signal,samples=[]) {
  const root=await mkdtemp(join(process.cwd(),'.condition-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,stringify({variables,execution:[{scenario:'shop',concurrency}],scenarios:{shop:{steps}}}));
  const plan=readProject(file);
  return {samples,run:()=>executeProject(plan,{directory:join(root,'results'),signal,sample:s=>samples.push(s)})};
}

test('nested loops preserve outer aliases, report each assertion and restore prior bindings',async t=>{
  const {run,samples}=await fixture(t,[
    {'for-each':'${products}',as:'item',index:'idx',steps:[
      {repeat:2,steps:[
        {if:'item.price > 0 && idx == loop.parent.index',then:[
          {increment:{name:'shared.total',by:'${item.price}'},save:'sum'},
          {assert:{expression:'sum >= item.price'},label:'sum'},
          {'for-each':[{price:0}],as:'item',steps:[{assert:'item.price == 0'}]},
          {assert:'item.price > 0'}
        ],else:[{assert:false}]}
      ]},
      {assert:'loop.index == idx'}
    ]},
    {assert:'item == "prior" && shared.total == 10'},
    {repeat:0,steps:[{assert:false}]},
    {'for-each':[],steps:[{assert:false}]}
  ],{products:[{price:2},{price:3}],item:'prior'});
  assert.equal((await run()).completed,1);
  assert.equal(samples.filter(s=>s.stepLabel==='sum').length,4);
  assert.ok(samples.every(s=>s.outcome==='passed'));
});

test('two users coordinate using a FIFO, timed barrier, counter and published value',async t=>{
  const {run}=await fixture(t,[
    {if:'user.id == 1',then:[
      {push:{queue:'orders',value:{id:123}}},
      {publish:{name:'shared.ready',value:true}}
    ],else:[
      {await:{variable:'shared.ready',timeout:'2s'},save:'ready'},
      {pop:{queue:'orders',timeoutMs:1000},save:'order'},
      {assert:'ready && order.id == 123'}
    ]},
    {increment:{name:'done'}},
    {barrier:{name:'ready',count:2,timeout:'2s'}},
    {assert:{actual:'${shared.done}',equals:2}}
  ],{},2);
  assert.equal((await run()).completed,2);
});

test('assertion mismatch has assertion outcome without including secrets in samples',async t=>{
  const {run,samples}=await fixture(t,[{assert:'privateText == "mismatch"'}],{privateText:'secret-42'});
  await assert.rejects(run,/Assertion failed/);
  assert.deepEqual(samples.map(s=>s.outcome),['failed_assertion','failed_assertion']);
  assert.ok(!JSON.stringify(samples).includes('secret-42'));
});

test('preflight checks both branches before executing any action',async t=>{
  for (const [branch,conditionValue,line] of [['else',true,12],['then',false,11]]) {
    const samples=[];
    const control={if:conditionValue,then:[],else:[]};
    control[branch]=[{assert:'true()'}];
    await assert.rejects(fixture(t,[{assert:true},control],{},1,new AbortController().signal,samples),
      new RegExp(`shop\\.steps\\[1\\]\\.${branch}\\[0\\].*shop\\.yaml:${line}:13: Unexpected condition token at 2`));
    assert.deepEqual(samples,[]);
  }
  for (const invalid of [{'for-each':[1],as:'user',steps:[]},{await:{}},{repeat:-1,steps:[]}]) {
    const {run,samples}=await fixture(t,[{assert:true},{if:true,then:[],else:[invalid]}]);
    await assert.rejects(run);
    assert.deepEqual(samples,[]);
  }
});

test('cancellation interrupts blocked participants and no-op repeats',async t=>{
  for (const step of [{barrier:{name:'slow',count:2,timeout:'2s'}},{repeat:10000000,steps:[]}]) {
    const c=new AbortController();
    const {run}=await fixture(t,[step],{},1,c.signal);
    const timer=setTimeout(()=>c.abort(),20);
    try {await assert.rejects(run,/abort/i);}
    finally {clearTimeout(timer);}
  }
});

test('misspelled or conflicting control options fail before traffic',async t=>{
  await assert.rejects(fixture(t,[{assert:true},
    {increment:{name:'shared.n'},publish:{name:'shared.x',value:1}},
  ]),/shop.yaml:11:9 publish conflicts with increment at 9:9/);
  for (const step of [
    {repeat:2,steps:[],when:'unsupported'},
    {'for-each':'unbound',steps:[]},
    {if:true,then:[],otherwise:[{assert:false}]},
    {publish:{name:'ready',value:true},timeout:'1s'},
    {assert:{actual:1,equals:1},message:42}
  ]) {
    const {samples,run}=await fixture(t,[{assert:true},step]);
    await assert.rejects(run);
    assert.deepEqual(samples,[]);
  }
  const samples=[];
  await assert.rejects(fixture(t,[{assert:true},{if:'false && user.__proto__',then:[]}],{},1,new AbortController().signal,samples),
    /shop\.steps\[1\].*shop\.yaml:9:9: Invalid variable name in condition/);
  assert.deepEqual(samples,[]);
});

test('automatic labels separate nested steps but group repetitions of the same step',async t=>{
  const {run,samples}=await fixture(t,[
    {assert:true},
    {if:'user.id == 1',then:[{assert:true}],else:[{assert:true},{id:'named',assert:true}]},
    {repeat:2,steps:[{assert:true},{assert:true,label:'custom'}]},
    {transaction:'checkout',steps:[{assert:true},{if:true,then:[{assert:true}]}]}
  ],{},2);
  assert.equal((await run()).completed,2);
  const counts={};
  for(const sample of samples.filter(row=>row.sampleKind==='step'))
    counts[sample.stepLabel]=(counts[sample.stepLabel]??0)+1;
  assert.deepEqual(counts,{'Step 1':2,'Step 2.then.1':1,'Step 2.else.1':1,named:1,'Step 3.1':4,custom:4,'Step 4.1':2,'Step 4.2.then.1':2});
});
