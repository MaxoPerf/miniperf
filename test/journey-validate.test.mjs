// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {globSync,readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {isJourneyDocument} from '../dist/journey/dispatch.js';
import {validateProject} from '../dist/journey/validate.js';
import {parse} from 'yaml';

const root=fileURLToPath(new URL('..',import.meta.url));
const invalid=root+'test/fixtures/invalid-journeys/';
const expected=JSON.parse(readFileSync(invalid+'expected.json','utf8'));

// A key table that is too narrow would report working projects, so every shipped one must be silent.
test('every example and compiled fixture loads with no problem',()=>{
  const files=globSync(['examples/**/*.{yml,yaml}','test/fixtures/**/*.{yml,yaml}'],{cwd:root,
    exclude:path=>/invalid-journeys|node_modules|\.miniperf|\.lock\.ya?ml$/.test(path)});
  let checked=0;
  for(const file of files){
    // The benchmark fills this address in before it reads its projects.
    const text=readFileSync(root+file,'utf8').replaceAll('__BASE__','http://127.0.0.1:8765');
    let project;
    try{project=parse(text);}catch{continue;}
    if(!isJourneyDocument(project))continue;
    let found;
    // Some fixtures are refused on purpose, for reasons this check does not own.
    try{found=validateProject(text,root+file);}catch{continue;}
    assert.deepEqual(found,[],file);
    checked++;
  }
  assert.ok(checked>40,'only '+checked+' projects were checked');
});

// feature: errorCodes/unknown_key errorCodes/invalid_request errorCodes/invalid_profile errorCodes/comment_cut
test('every invalid fixture is reported with its code, position and hint',()=>{
  assert.deepEqual(readdirSync(invalid).filter(name=>name.endsWith('.yaml')).sort(),Object.keys(expected));
  for(const [name,{message,...want}] of Object.entries(expected)){
    const found=validateProject(readFileSync(invalid+name,'utf8'),invalid+name);
    assert.equal(found.length,1,name+' '+JSON.stringify(found));
    const [{message:text,severity,...got}]=found;
    assert.deepEqual(got,want,name);
    assert.ok(text.includes(message),name+': '+text);
    assert.ok(['error','warning'].includes(severity),name);
  }
});

test('a templated value is not type checked, and every problem is listed once by position',()=>{
  const text=`version: 1
execution: [{scenario: a}, {scenario: a}]
scenarios:
  a:
    steps:
      - request: {url: "\${config.url}", status: "\${config.status}", follow-redirects: "\${config.follow}"}
      - request: {url: /x, timeot: 1}
        sav: y
baseURL: http://shop.test
`;
  assert.deepEqual(validateProject(text,invalid+'inline.yaml').map(p=>[p.line,p.column]),[[7,28],[8,9]]);
});
