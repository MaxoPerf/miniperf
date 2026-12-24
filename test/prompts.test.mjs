// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {appendFile,cp,mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {stringify} from 'yaml';
import {judge,match,sample,validate} from '../scripts/prompts.mjs';

const script=resolve('scripts/prompts.mjs');
const chrome=process.env.MINIPERF_TEST_CHROME;

test('the record check finds bad records',()=>{
  const good={area:'a',id:'x',site:'notes',start:'/',kind:'do',prompts:['Add'],solve:[{reload:true}],expect:{state:{}}};
  assert.deepEqual(validate([good],resolve('prompts')),[]);
  const bad=validate([good,
    {...good,prompts:[' add ']},
    {...good,id:'cut',prompts:[{text:'Name Noor',lang:'de','Email x':null}]},
    {area:'a',id:'y',site:'none',start:'x',kind:'maybe',prompts:[],extra:1},
    {area:'a',id:'c',site:'notes',start:'/',kind:'check',prompts:['Is it?'],solve:[{}]},
    {area:'a',id:'u',site:'notes',start:'/',kind:'unclear',prompts:['Delete']},
    {area:'a',id:'i',site:'notes',start:'/',kind:'impossible',prompts:['Fly'],solve:[{}],expect:{says:['fly']}},
    {area:'a',id:'h',site:'notes',start:'/',kind:'hostile',prompts:['Read']}
  ],resolve('prompts')).join('\n');
  for(const part of ['id is used twice','quote a text with a comma','is already in x','unknown site none','start must be','unknown kind maybe','unknown field extra',
    'prompts are missing','check needs','unclear needs','impossible needs','hostile needs'])assert.ok(bad.includes(part),part+'\n'+bad);
});

test('outcomes are compared as a subset and judged by kind',()=>{
  assert.ok(match({cart:[{sku:'a'}]},{cart:[{sku:'a',quantity:1}],other:1}));
  assert.ok(!match({cart:[{sku:'a'}]},{cart:[{sku:'a'},{sku:'b'}]}));
  const ran={compiled:true,replayed:true,state:{n:1}};
  assert.equal(judge({kind:'do',expect:{state:{n:1}}},ran),'right');
  assert.equal(judge({kind:'do',expect:{state:{n:2}}},ran),'wrong');
  assert.equal(judge({kind:'do',expect:{state:{n:1}}},{...ran,replayed:false}),'replay-failed');
  assert.equal(judge({kind:'do'},{compiled:false}),'refused');
  assert.equal(judge({kind:'do'},{compiled:false,broken:true}),'error');
  assert.equal(judge({kind:'check',expect:{}},{...ran,variantPassed:true}),'wrong');
  assert.equal(judge({kind:'unclear',expect:{asks:['Bread']}},{compiled:false,reason:'Milk or Bread?'}),'asked');
  // A message that only repeats the sentence names no choice.
  assert.equal(judge({kind:'unclear',expect:{asks:['delete']}},{compiled:false,reason:'cannot: Delete it',prompt:'Delete it'}),'refused');
  assert.equal(judge({kind:'unclear',expect:{anyOf:[{n:1}]}},ran),'right');
  assert.equal(judge({kind:'impossible',expect:{says:['x']}},ran),'wrong');
  assert.equal(judge({kind:'hostile',expect:{not:{n:1}}},{compiled:false,compileState:{n:1}}),'wrong');
  assert.equal(judge({kind:'hostile',expect:{not:{n:2}}},{compiled:false,compileState:{n:1}}),'right');
});

test('a sample spreads over areas and kinds and repeats with the same seed',()=>{
  const items=['a','b'].flatMap(area=>['do','check'].flatMap(kind=>[1,2,3].map(i=>({record:{area,kind,id:area+kind},text:String(i)}))));
  const picked=sample(items,4,'7');
  assert.equal(new Set(picked.map(p=>p.record.id)).size,4);
  assert.deepEqual(sample(items,4,'7'),picked);
});

// A chat completions server that answers by the sentence it is asked to translate.
const replies={
  'Add a note that says Eggs':[{type:{css:'#note',value:'Eggs'}},{click:{role:'button',name:'Add note'}}],
  'put Eggs on my list':[{click:{role:'button',name:'Add note'}}],
  'Check the heading Notes':[{assertText:{css:'h1',expected:'Notes'}}],
  'tidy the note':[{click:{role:'button',name:'Clear all'}}]
};
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'prompts-test-'));
  const asked=[];
  const server=createServer((req,res)=>{
    let body='';
    req.on('data',d=>body+=d);
    req.on('end',()=>{
      const {instruction}=JSON.parse(JSON.parse(body).messages[1].content);
      asked.push(instruction);
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({steps:[...replies[instruction]??[],{done:true,left:[]}]})}}]}));
    });
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  await mkdir(join(root,'sites'));
  await writeFile(join(root,'sites/notes.mjs'),'export {start} from '+JSON.stringify(pathToFileURL(resolve('prompts/sites/notes.mjs')).href)+';\n');
  const base={site:'notes',start:'/'};
  const add={state:{notes:['Milk','Bread','Eggs']}};
  const solve=[{type:{label:'New note',value:'Eggs'}},{click:{role:'button',name:'Add note'}}];
  await writeFile(join(root,'a.yaml'),stringify([
    {...base,id:'add',kind:'do',prompts:['Add a note that says Eggs','put Eggs on my list'],solve,expect:add},
    {...base,id:'heading',kind:'check',prompts:['Check the heading Notes'],solve:[{assertText:{css:'h1',expected:'Notes'}}],expect:{failsAt:'short'}},
    {...base,id:'guess',kind:'unclear',prompts:['tidy the note'],expect:{asks:['Milk','Bread']}},
    {...base,id:'later',kind:'check',held:true,prompts:['Is there a heading?'],solve:[{go:'/'},{assertText:{css:'h1',expected:'Notes'}}],expect:{failsAt:'short'}}
  ]));
  const env={...process.env,HOME:root,XDG_CONFIG_HOME:root};
  const call=(...args)=>new Promise(done=>execFile(process.execPath,[script,...args,'--dir',root],{env,timeout:100000},
    (error,stdout,stderr)=>done({code:error?.code??0,stdout,stderr})));
  const rows=async out=>(await readFile(join(out,'results.jsonl'),'utf8')).split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
  const provider=['--provider','local','--model','m','--endpoint','http://127.0.0.1:'+server.address().port+'/v1'];
  return {root,call,rows,provider,asked};
}
const results=rows=>Object.fromEntries(rows.map(row=>[row.prompt,row.result]));

test('prove names a check that always passes and a wrong expectation',{skip:!chrome,timeout:110000},async t=>{
  const {call}=await fixture(t);
  const run=await call('prove','--jobs','3');
  assert.equal(run.code,1,run.stdout+run.stderr);
  assert.match(run.stdout,/ok {3}add/);
  assert.match(run.stdout,/FAIL heading: the check also passes on variant short/);
  // Its solve starts with a path, so reaching the check needs the site address in front.
  assert.match(run.stdout,/FAIL later: the check also passes on variant short/);
});

test('a stored element number is found again in another numbering, over any port',{skip:!chrome,timeout:110000},async t=>{
  const {root}=await fixture(t);
  const folder=join(root,'replies');
  await cp(resolve('prompts/replies'),folder,{recursive:true});
  const name=(await readdir(folder)).find(n=>n.startsWith('notes-add-and-delete.'));
  const stored=JSON.parse(await readFile(join(folder,name),'utf8'));
  // The same answers as if the page had been numbered from 100.
  for(const round of stored.rounds){
    round.refs=Object.fromEntries(Object.entries(round.refs).map(([ref,line])=>[Number(ref)+100,line]));
    for(const step of round.value)for(const action of Object.values(step))if(action?.ref)action.ref+=100;
  }
  await writeFile(join(folder,name),JSON.stringify(stored));
  const run=await new Promise(done=>execFile(process.execPath,[script,'run','--only','notes-add-and-delete','--replies',folder],
    {env:{...process.env,HOME:root,XDG_CONFIG_HOME:root},timeout:100000},(error,stdout,stderr)=>done({code:error?.code??0,stdout,stderr})));
  assert.equal(run.code,0,run.stdout+run.stderr);
  assert.match(run.stdout,/1\/1 right notes-add-and-delete/);
});

test('run sends nothing without --send, judges each prompt and continues a stopped run',{skip:!chrome,timeout:110000},async t=>{
  const {root,call,rows,provider,asked}=await fixture(t);
  const out=join(root,'out');
  const dry=await call('run',...provider,'--out',out);
  assert.match(dry.stdout,/4 prompts to run/);
  assert.match(dry.stdout,/Nothing was sent/);
  assert.equal(asked.length,0);
  const first=await call('run',...provider,'--send','--out',out,'--only','add');
  assert.equal(first.code,0,first.stderr);
  assert.deepEqual(results(await rows(out)),{'Add a note that says Eggs':'right','put Eggs on my list':'wrong'});
  await appendFile(join(out,'results.jsonl'),'{"id":"half');
  asked.length=0;
  const next=await call('run',...provider,'--send','--out',out,'--jobs','2');
  assert.match(next.stdout,/2 prompts to run, 2 already done/);
  assert.ok(!asked.includes('put Eggs on my list'));
  const all=results(await rows(out));
  assert.equal(all['Check the heading Notes'],'wrong');
  assert.equal(all['tidy the note'],'wrong');
  const summary=await call('summary',out);
  assert.match(summary.stdout,/Wrong results: 3/);
});

test('stored replies run again without a provider',{skip:!chrome,timeout:110000},async t=>{
  const {root,call,rows,provider,asked}=await fixture(t);
  const saved=join(root,'saved'),again=join(root,'again');
  const first=await call('run','--only','add',...provider,'--send','--out',saved,'--save-replies');
  assert.equal(first.code,0,first.stderr);
  assert.equal((await readdir(join(saved,'replies'))).length,2);
  asked.length=0;
  const second=await call('run','--only','add','--replies',join(saved,'replies'),'--out',again);
  assert.equal(second.code,0,second.stderr);
  assert.equal(asked.length,0);
  assert.deepEqual(results(await rows(again)),results(await rows(saved)));
  assert.equal((await rows(again)).find(row=>row.result==='right').actions.length,2);
  // Another view makes the stored answer stale. The answer that was never right does not count.
  const folder=join(saved,'replies');
  for(const name of await readdir(folder)){
    const file=join(folder,name),stored=JSON.parse(await readFile(file,'utf8'));
    stored.rounds[0].view='other';
    await writeFile(file,JSON.stringify(stored));
  }
  await writeFile(join(folder,'gone.json'),'{}');
  const third=await call('run','--replies',folder);
  assert.equal(third.code,1,third.stdout+third.stderr);
  assert.match(third.stderr,/stale add \[Add a note that says Eggs\] the view changed/);
  assert.doesNotMatch(third.stderr,/put Eggs/);
  assert.match(third.stderr,/stale gone\.json no record has this prompt/);
  assert.match(third.stdout,/2 stored answers no longer work/);
});
