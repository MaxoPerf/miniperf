// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {recordCommand} from '../dist/journey/record.js';
import {journeyCommand} from '../dist/journey/cli.js';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:120000};
const origin='http://shop.test';
const page=color=>'<title>Shop</title><body style="margin:0;background:#fff"><div style="position:absolute;left:20px;top:30px;width:50px;height:40px;background:'+color+'"></div><b id="n"></b><script>fetch("/api/cart").then(r=>r.json()).then(j=>{document.getElementById("n").textContent=j.items;document.body.setAttribute("data-done","1")})</script></body>';
const entry=(url,mimeType,text)=>({request:{method:'GET',url,headers:[],cookies:[]},
  response:{status:200,headers:[{name:'content-type',value:mimeType}],content:{mimeType,text}}});
const har=color=>({log:{version:'1.2',entries:[entry(origin+'/','text/html',page(color)),entry(origin+'/api/cart','application/json','{"items":3}')]}});

async function capture(dir,name,color) {
  await writeFile(join(dir,name+'.har'),JSON.stringify(har(color)));
  const out=join(dir,name+'.yaml');
  assert.equal(await recordCommand(['--from','har',join(dir,name+'.har'),'--output',out]),0);
  // The HAR path writes request steps; point the same scenario (and its recordedResponses block) at a browser step.
  const project=parse(await readFile(out,'utf8'));
  project.browser={executablePath};
  project.scenarios.recorded.steps=[{go:origin+'/'},{assertText:{css:'#n',expected:'3'}}];
  await writeFile(out,stringify(project));
  return out;
}

async function replay(file,...flags) {
  const errors=[];
  const original=console.error,log=console.log;
  console.error=(...a)=>errors.push(a.join(' '));console.log=()=>{};
  try {return {code:await journeyCommand('run',['--deterministic','--trust-tools',...flags,file]),errors};}
  finally {console.error=original;console.log=log;}
}

test('HAR capture -> deterministic baseline -> unchanged passes -> changed capture fails with the drift',native,async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.recordreplay-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const red=await capture(dir,'red','#f00');
  const first=await replay(red,'--baseline','main');
  assert.deepEqual([first.code,first.errors],[0,[]]);
  const same=await replay(red,'--baseline','main');
  assert.deepEqual([same.code,same.errors],[0,[]]);
  const blue=await capture(dir,'blue','#00f');
  // Same baseline name and directory: baselines are keyed by scenario and step, not by project file.
  const changed=await replay(blue,'--baseline','main');
  assert.equal(changed.code,3);
  assert.match(changed.errors.join('\n'),/recorded: step 2 changed .*region \(\d+,\d+,\d+,\d+\)|Recorded response changed: GET http:\/\/shop\.test\//);
  const update=await replay(blue,'--update-baseline','--baseline','main');
  assert.deepEqual([update.code,update.errors],[0,[]]);
  assert.equal((await replay(blue,'--baseline','main')).code,0);
});
