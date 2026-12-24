#!/usr/bin/env node
// Which feature lacks a proof on which test tier. See CONTRIBUTING.md#test-tiers.
//   node scripts/tier-gaps.mjs                  print the count of gaps per area and tier
//   node scripts/tier-gaps.mjs --area commands  list the gaps of one area
//   node scripts/tier-gaps.mjs --write          rewrite test/tier-gaps.json
//   node scripts/tier-gaps.mjs --check [--base <ref>]   check labels and the gap file, also against the file in <ref>
import {execFileSync} from 'node:child_process';
import {readdirSync,realpathSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {areas,gaps,labelProblems,read,tests} from './features.mjs';
import {isTest} from './test-files.mjs';

const list='test/tier-gaps.json';
const root=fileURLToPath(new URL('..',import.meta.url));

export const testFiles=()=>[...tests,...readdirSync(new URL('../examples',import.meta.url),{recursive:true})
  .map(file=>'examples/'+file.replaceAll('\\','/')).sort()].filter(isTest);

const without=(tiers,others=[])=>tiers.filter(tier=>!others.includes(tier));

/** Where the gap file differs from the computed gaps. */
export function gapProblems(computed,listed){
  const problems=[];
  for(const [key,tiers] of Object.entries(computed)){
    const missing=without(tiers,listed[key]);
    if(missing.length)problems.push(key+' lacks '+missing.join(', ')+'. Add the tests, see CONTRIBUTING.md#test-tiers');
  }
  for(const [key,tiers] of Object.entries(listed)){
    const stale=without(tiers,computed[key]);
    if(stale.length)problems.push(list+' lists '+key+' for '+stale.join(', ')+', which is proven now. Remove it');
  }
  return problems;
}

/** Entries that the gap file in `ref` does not have. A ref without the file has nothing to compare. */
function added(ref,listed){
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:1<<26});
  const commit=git('rev-parse','--verify','--end-of-options',ref+'^{commit}').trim();
  if(!git('ls-tree','--name-only',commit,'--',list))return [];
  const before=JSON.parse(git('show',commit+':'+list));
  return Object.entries(listed).map(([key,tiers])=>[key,without(tiers,before[key])]).filter(([,tiers])=>tiers.length)
    .map(([key,tiers])=>list+' adds '+key+' ('+tiers.join(', ')+'). The list can only shrink');
}

async function main(){
  const {values:{area,write,check,base}}=parseArgs({options:{area:{type:'string'},write:{type:'boolean'},check:{type:'boolean'},base:{type:'string'}}});
  if(base!==undefined&&!check)throw new Error('--base needs --check');
  const computed=await gaps();
  if(check){
    const listed=JSON.parse(read(list));
    const problems=[...testFiles().flatMap(file=>labelProblems(file)),...gapProblems(computed,listed),...base===undefined?[]:added(base,listed)];
    for(const problem of problems)console.error(problem);
    if(problems.length)process.exitCode=1;
    return;
  }
  // One line per feature, so a change of one feature is a change of one line.
  if(write)return writeFileSync(new URL('../'+list,import.meta.url),'{\n'+Object.entries(computed)
    .map(([key,tiers])=>'  '+JSON.stringify(key)+': '+JSON.stringify(tiers.toSorted()).replaceAll(',',', ')).join(',\n')+'\n}\n');
  const names=Object.keys(await areas()),of=area=>Object.entries(computed).filter(([key])=>key.startsWith(area+'/'));
  if(area!==undefined){
    if(!names.includes(area))throw new Error('Unknown area '+area+'. Use one of '+names.join(', '));
    for(const [key,tiers] of of(area))console.log(key+': '+tiers.join(', '));
    return;
  }
  console.table(Object.fromEntries(names.map(area=>[area,Object.fromEntries(['unit','integration','e2e']
    .map(tier=>[tier,of(area).filter(([,tiers])=>tiers.includes(tier)).length]))])));
}

if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await main();
