// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {transactionHistogramBin} from '../dist/hdr.js';
import {ResultAggregator} from '../dist/results.js';

// Independently observed from the pinned 1.16.50 and 1.17.4 runtime counters.
const fixtures=[[0,0],[.0005,0],[.5,0],[.9994,0],[.9995,0],[.9999,1],[1.5,1],[2.5,2],[10.5,10],[1023.9999,1024],[2046.9,2046],[2047.9,2047],[2048,2049],[2049,2049],[2050,2051],[2051,2051],[4095,4095],[4096,4099],[4097,4099],[4098,4099],[4100,4103],[8192,8199],[8193,8199],[10000.25,10007],[60000.5,60031],[3600000,3600383],[3600001,3600383]];
test('transaction histogram records observed highest-equivalent bin',()=>{
 for(const [input,expected] of fixtures) assert.equal(transactionHistogramBin(input),expected,`elapsed ${input}`);
});
test('transaction and sidecar tiers preserve their distinct binning and percentiles',()=>{
 const result=new ResultAggregator();
 const base={timestampMs:1000,scenarioId:'scn-0000000001',scenarioRef:'s',executor:'fixture',label:'checkout',outcome:'passed'};
 for(const elapsedMs of [2048,2049,4096]) result.add({...base,sampleKind:'transaction',elapsedMs});
 for(const elapsedMs of [2048,2049,4096]) result.add({...base,sampleKind:'step',stepLabel:'step',elapsedMs});
 assert.deepEqual(result.snapshot().rtHist,{'2049':2,'4099':1});
 assert.equal(result.snapshot().p95Ms,4099);
 assert.deepEqual(result.snapshot({sampleKind:'step'}).rtHist,{'2048':1,'2049':1,'4096':1});
});
