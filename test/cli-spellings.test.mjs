// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {parseArguments} from '../dist/arguments.js';
import {defaults} from '../dist/defaults.js';
import {parseArgs} from '../dist/cli-options.js';

test('every shipped alias and long option accepts either dash count',()=>{
  for(const name of Object.keys(defaults['cli-aliases'])){
    for(const prefix of ['-','--']) assert.deepEqual(parseArguments([prefix+name]).aliases,[name]);
  }
  for(const flag of ['log=-verbose','option=a=-help','quiet','verbose','version','help','no-system-configs','exclude-failed-transactions']){
    assert.deepEqual(parseArguments(['-'+flag]),parseArguments(['--'+flag]));
  }
  assert.equal(parseArguments(['-log','-help']).logFile,'-help');
  assert.deepEqual(parseArguments(['--','-help','--install-tools']).configFiles,['-help','--install-tools']);
  assert.deepEqual(parseArguments(['-vq','-custom']).aliases,['vq','custom']);
  assert.deepEqual(parseArguments(['--smoke','test.yml']),parseArguments(['-smoke','test.yml']));
  assert.throws(()=>parseArguments(['--install-tools=yes']));
  assert.throws(()=>parseArguments(['--help','--missing','test.yml']));
});

test('future options preserve attached values, short forms and the end marker',()=>{
  const parsed=parseArgs({args:['-future-option=-help','-v','--','-future-option'],allowPositionals:true,
    options:{'future-option':{type:'string'},verbose:{type:'boolean',short:'v'}}});
  assert.equal(parsed.values['future-option'],'-help');
  assert.equal(parsed.values.verbose,true);
  assert.deepEqual(parsed.positionals,['-future-option']);
});

// feature: commands/ai
test('CLI dispatch and nested commands agree for single and double dashes',()=>{
  const run=(args,bin='cli')=>execFileSync(process.execPath,['dist/'+bin+'.js',...args],{encoding:'utf8',timeout:15000});
  for(const args of [['plan','examples/api/journey/forest.yaml','-explain'],['project','schema','lock','-json'],
    ['project','pack','examples/performance/mixed-load/group.yaml','-json'],['sdk','-help'],['mcp','-help'],
    ['cloud','-help'],['assistant','hosted','-help'],['ai','probe','-help']]){
    assert.equal(run(args),run([...args.slice(0,-1),'-'+args.at(-1)]));
  }
  for(const bin of ['jmx2yaml','soapui2yaml','swagger2yaml']){
    assert.equal(run(['-help'],'converters/'+bin),run(['--help'],'converters/'+bin));
  }
});
