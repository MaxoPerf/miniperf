// docs/feature-reference.md: per feature, its document, runnable fixture and the expected result that fixture asserts.
// Usage: node scripts/feature-reference.mjs [--write]
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {read} from './features.mjs';

/** Title of the first test declared under the `// feature:` marker of `key`, or null. */
export function assertedResult(text,key){
  const lines=text.split('\n');
  for(let i=0;i<lines.length;i++){
    const marker=/^\s*\/\/ (?:integration )?feature: (.+)$/.exec(lines[i]);
    if(!marker||!marker[1].split(/[ ,]+/).includes(key))continue;
    // Joined, because a long title sits on the line after `test(`; a loop may prefix it with its variable.
    const title=/(?:test|live)\(\s*(?:(\w+)\s*\+\s*)?(['"`])((?:\\.|(?!\2).)*)\2/.exec(lines.slice(i+1,i+60).join('\n'));
    if(title)return (title[1]?'<'+title[1]+'>':'')+title[3].replace(/\\(.)/g,'$1');
  }
  return null;
}

const cell=text=>text.replace(/\|/g,'\\|');

export function renderReference(matrix,load=read){
  const out=['# Feature reference','',
    'Generated from `docs/feature-matrix.json` and the tests it names. The fixture is the test file to run with `node --test`. The expected result is the title of the test that asserts it. A row marked gap has no asserting test yet and is not a support claim.',''];
  for(const [area,{concepts,reference,expected,recovery,features}] of Object.entries(matrix.areas)){
    out.push('## '+area,'',expected,'','Concepts: `'+concepts+'`. Reference: '+reference.map(path=>'`'+path+'`').join(', ')+'.','',
      'Failure recovery: `'+recovery+'`.','',
      '| Feature | How-to | Fixture | Expected result |','| --- | --- | --- | --- |');
    for(const [name,{doc,test}] of Object.entries(features).sort(([a],[b])=>a<b?-1:1)){
      const result=test?assertedResult(load(test),area+'/'+name):null;
      out.push('| `'+name+'` | `'+doc+'` | '+(test?'`'+test+'`':'gap')+' | '+
        (result?cell(result):test?'see the test file':'gap')+' |');
    }
    out.push('');
  }
  return out.join('\n');
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const text=renderReference(JSON.parse(read('docs/feature-matrix.json')));
  if(process.argv.includes('--write'))writeFileSync(new URL('../docs/feature-reference.md',import.meta.url),text);
  else process.stdout.write(text);
}
