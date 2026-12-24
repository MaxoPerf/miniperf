// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {Canvas,chart,detectLook,fit,fitColumns,hbar,keyRows,percent,resample,scaleTop,spark,stackedColumns,wrapWords,width,clock} from '../dist/terminal/chart.js';
import {ResultAggregator,percentileOf} from '../dist/results.js';

const braille=/[⠁-⣿]/u;
const draw=(look,w=40,h=8)=>{
  const canvas=new Canvas(w,h,look);
  chart(canvas,0,0,w,h,{title:'Throughput',note:'now 4',span:60,layers:[{values:[0,2,4,null,8,4],style:'cy',fill:true}]});
  return canvas;
};

test('charts draw measured values inside their box, with braille or plain ASCII',()=>{
  const unicode=draw({color:false,unicode:true}).lines();
  assert.match(unicode[0],/^╭─ Throughput ─+ now 4 ─╮$/);
  assert.ok(unicode.some(line=>braille.test(line)));
  assert.match(unicode.join('\n'),/8┤/);
  assert.match(unicode.join('\n'),/00:00.*01:00/);
  assert.ok(unicode.every(line=>width(line)<=40));
  const plain=draw({color:false,unicode:false}).lines().join('\n');
  assert.match(plain,/^\+- Throughput/);
  assert.match(plain,/#/);
  assert.doesNotMatch(plain,/[^\x00-\x7f]/);
});

test('a missing value leaves a gap instead of a zero',()=>{
  assert.equal(spark([0,null,8],3,{color:false,unicode:true}),'▁ █');
  assert.deepEqual(resample([1,null,3,4],2),[1,4]);
  assert.deepEqual(resample([2,6],4),[2,2,6,6]);
  assert.deepEqual(resample([],2),[null,null]);
  const canvas=new Canvas(4,2);
  stackedColumns(canvas,0,0,4,2,[{values:[0,0,4,null],style:'rd'}],4);
  assert.deepEqual(canvas.lines(),['  █','  █']);
});

test('colour is applied only for a colour terminal and never carries terminal commands from data',()=>{
  const canvas=new Canvas(30,1,{color:true,unicode:true});
  canvas.put(0,0,'a\x1b[2Jb\u202ec','b rd');
  assert.match(canvas.painted()[0],/^\x1b\[1;31mab c\x1b\[0m$/);
  const tty={isTTY:true,getColorDepth:()=>8};
  assert.deepEqual(detectLook(tty,{LANG:'en_US.UTF-8'}),{color:true,unicode:true});
  assert.deepEqual(detectLook(tty,{NO_COLOR:'1'}),{color:false,unicode:true});
  assert.deepEqual(detectLook(tty,{TERM:'dumb'}),{color:false,unicode:false});
  assert.deepEqual(detectLook({isTTY:false},{LC_ALL:'C'}),{color:false,unicode:false});
});

test('wide text clips on cell boundaries and prose wraps at words',()=>{
  const canvas=new Canvas(5,1);
  canvas.put(0,0,'界界界');
  assert.equal(canvas.lines()[0],'界界');
  assert.equal(fit('abcdefgh',5),'abcd…');
  const lines=wrapWords('  --flag NAME   Read the provider key from this environment variable',40);
  assert.ok(lines.length>1&&lines.every(line=>line.length<=40));
  assert.equal(lines.join(' ').replace(/\s+/g,' ').trim(),'--flag NAME Read the provider key from this environment variable');
});

test('scales, bars, rates and clocks stay exact at the edges',()=>{
  assert.equal(scaleTop(0),1);assert.equal(scaleTop(41),50);assert.equal(scaleTop(1000),1000);
  assert.equal(hbar(1,1000,10),'▏');assert.equal(hbar(0,10,10),'');
  assert.equal(hbar(10,10,4,{color:false,unicode:false}),'####');
  assert.equal(percent(1,100000),'<0.01%');assert.equal(percent(99999,100000),'>99.99%');
  assert.equal(percent(0,0),'0%');assert.equal(percent(3,3),'100%');
  assert.equal(clock(65),'01:05');assert.equal(clock(3725),'1:02:05');
});

test('narrow tables keep the important columns and key bars drop no key',()=>{
  const columns=[{head:'name',width:12,priority:0},{head:'avg',width:7,priority:5},{head:'count',width:7,priority:1},{head:'p95',width:6,priority:1}];
  assert.deepEqual(fitColumns(columns,30).map(c=>c.head),['name','count','p95']);
  const keys=Array.from({length:12},(_,i)=>[String(i),'action '+i]);
  const rows=keyRows(keys,45);
  assert.equal(rows.flat().length,12);
  assert.ok(rows.length>1&&rows.every(row=>row.reduce((n,[k,l])=>n+k.length+l.length+3,0)<=45));
});

test('grouped summaries merge histograms so every percentile is a measured one',()=>{
  const aggregate=new ResultAggregator();
  for(let i=1;i<=10;i++)aggregate.add({timestampMs:i<=5?1000:2000,scenarioId:'a',executor:'x',label:'l',sampleKind:'transaction',outcome:'passed',elapsedMs:i*10});
  const all=aggregate.groups({},()=>0).get(0);
  assert.equal(all.count,10);
  assert.equal(percentileOf(all,.5),50);
  assert.equal(percentileOf(all,.9),90);
  const seconds=aggregate.groups({},scope=>scope.timestampMs);
  assert.deepEqual([...seconds].map(([second,s])=>[second,s.count,percentileOf(s,.5)]),[[1000,5,30],[2000,5,80]]);
  assert.equal(percentileOf(undefined,.5),null);
  assert.equal(percentileOf(new ResultAggregator().snapshot(),.5),null);
});
