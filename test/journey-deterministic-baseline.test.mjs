// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import {newDeterministicRun,afterStep} from '../dist/journey/deterministic-replay.js';
import {fileStore,compareToBaseline,describeDrift} from '../dist/journey/baseline-diff.js';
import {native,serve,open} from './journey-deterministic-helpers.mjs';

const html=(color,extra='')=>'<body style="margin:0;background:#fff"><div style="position:absolute;left:40px;top:50px;width:60px;height:30px;background:'+color+'"></div>'+extra+'</body>';

function png(w,h,fill) {
  const image=new PNG({width:w,height:h});
  image.data.fill(fill);
  return PNG.sync.write(image);
}

test('compareToBaseline reports regions, ratio and dimension mismatches without throwing',()=>{
  const a=png(32,32,255);
  assert.deepEqual(compareToBaseline(a,a),{changedRatio:0,changedRegions:[]});
  const image=PNG.sync.read(a);
  for(let y=4;y<8;y++)for(let x=8;x<12;x++)image.data.fill(0,4*(y*32+x),4*(y*32+x)+3);
  const diff=compareToBaseline(a,PNG.sync.write(image));
  assert.deepEqual(diff.changedRegions,[{x:8,y:4,w:4,h:4}]);
  assert.equal(diff.changedRatio,16/1024);
  assert.match(compareToBaseline(a,png(16,32,255)).failure,/32x32 but the page is 16x32/);
  assert.match(describeDrift({scenario:'checkout',step:3,changedRatio:0.021,changedRegions:[{x:120,y:340,w:80,h:24}]}),
    /checkout: step 3 changed 2\.1% of frame, region \(120,340,80,24\)/);
});

async function step(t,store,origin,{update=false,ignore}={}) {
  const run=newDeterministicRun('ab'.repeat(32),undefined,{name:'main',store,update});
  const session=await open(t,run);
  await session.page.goto(origin+'/');
  await afterStep(run,session.page,'checkout',1,5000,ignore);
  await session.close();
  return run;
}

test('first run writes the baseline, an unchanged run is clean, a changed page drifts, update rewrites',native,async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.det-base-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=fileStore(dir,'main');
  let color='#f00';
  const live=await serve(t,(req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(html(color)));
  const first=await step(t,store,live.origin);
  assert.deepEqual([first.report,first.failures],[[],[]]);
  assert.deepEqual(await readdir(join(dir,'.miniperf','baselines','main')),['checkout-1.png']);
  const second=await step(t,store,live.origin);
  assert.deepEqual([second.report,second.failures],[[],[]]);
  color='#00f';
  const changed=await step(t,store,live.origin);
  assert.equal(changed.report.length,1);
  assert.deepEqual(changed.report[0].changedRegions,[{x:40,y:50,w:60,h:30}]);
  await step(t,store,live.origin,{update:true,ignore:['div']});
  color='#0f0';
  assert.deepEqual((await step(t,store,live.origin,{ignore:['div']})).report,[]);
  assert.equal((await step(t,store,live.origin)).report.length,1);
  const update=await step(t,store,live.origin,{update:true});
  assert.deepEqual([update.report,update.failures],[[],[]]);
  assert.deepEqual((await step(t,store,live.origin)).report,[]);
});

test('a different viewport size is a reported failure, not a crash',native,async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.det-base-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=fileStore(dir,'main');
  await store.write('checkout-1',png(10,10,255));
  const live=await serve(t,(req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(html('#f00')));
  const run=await step(t,store,live.origin);
  assert.equal(run.failures.length,1);
  assert.match(run.failures[0],/checkout: step 1 baseline is 10x10 but the page is/);
});

test('baseline names cannot escape the baselines directory',()=>{
  assert.throws(()=>fileStore('/tmp','../x'),/Baseline names/);
});
