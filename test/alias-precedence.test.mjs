import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {stringify} from 'yaml';
import {parseArguments} from '../dist/arguments.js';
import {loadConfig} from '../dist/config.js';
import {defaults} from '../dist/defaults.js';

// Effects of the reference 10-base-config cli-aliases: [alias, path, file value, alias value, override value].
const cases=[
  ['detach','modules.cloud.detach',false,true,false],
  ['func','settings.aggregator','consolidator','functional-consolidator','consolidator'],
  ['gui','modules.jmeter.gui',false,true,false],
  ['lint','cli.linter.lint-and-exit',false,true,false],
  ['local','provisioning','cloud','local','cloud'],
  ['nolint','cli.linter.disable',false,true,false],
  ['public','modules.maxoperf.public-report',false,true,false],
  ['sequential','modules.local.sequential',false,true,false],
];
const at=(config,path)=>path.split('.').reduce((value,key)=>value?.[key],config);
const nest=(path,value)=>path.split('.').reduceRight((inner,key)=>({[key]:inner}),value);

// feature: toolKeys/args
test('built-in aliases override files and included files, and -o overrides the alias',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'alias-precedence-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [alias,path,before,after,override] of cases){
    const file=join(dir,alias+'.yml'),included=join(dir,alias+'-include.yml');
    await writeFile(included,stringify(nest(path,before)));
    await writeFile(file,stringify({'included-configs':[included]}));
    const load=async args=>{
      const parsed=parseArguments([file,...args]);
      return at(await loadConfig(parsed.configFiles,{aliases:parsed.aliases,overrides:parsed.overrides,defaults,env:{}}),path);
    };
    assert.equal(await load([]),before,alias+' without the alias');
    for(const spelling of ['-'+alias,'--'+alias])assert.equal(await load([spelling]),after,spelling);
    assert.equal(await load(['-'+alias,'-o',path+'='+override]),override,alias+' override');
  }
});
