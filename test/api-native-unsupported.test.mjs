// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stringify} from 'yaml';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';

// The "No" rows of docs/native-api-parity.md: refused, never approximated.
const request={request:{url:'https://shop.example/',status:200}};
const project=(change={})=>({version:1,execution:[{executor:'http',scenario:'a'}],
  scenarios:{a:{steps:[request]}},...change});

test('journey features without a native equivalent are rejected',()=>{
  apiNativePlan(stringify(project()));
  const steps=list=>({scenarios:{a:{steps:list}}});
  for(const [name,change] of Object.entries({
    condition:steps([{if:'ready',then:[request]}]),
    loop:steps([{forEach:['a'],as:'item',do:[request]}]),
    transaction:steps([{transaction:'buy',steps:[request]}]),
    hooks:{hooks:{beforeRun:[]}},
    profiles:{profiles:{quick:{}}},
    plugins:{plugins:[]},
    browser:{browser:{headless:true}},
    scenarios:{scenarios:{a:{steps:[request]},b:{steps:[request]}}},
    executions:{execution:[{executor:'http',scenario:'a'},{executor:'http',scenario:'a'}]},
    mixed:{execution:[{executor:'browser',scenario:'a'}]},
    ...Object.fromEntries(['k6','jmeter','locust','gatling'].map(engine=>
      ['alongside '+engine,{execution:[{executor:'http',scenario:'a'},{executor:engine,scenario:'a'}]}])),
    liveControl:{execution:[{executor:'http',scenario:'a','live-control':{}}]},
  }))assert.throws(()=>apiNativePlan(stringify(project(change))),Error,name);
});
