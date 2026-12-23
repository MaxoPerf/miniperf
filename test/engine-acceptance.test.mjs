import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import zlib from 'node:zlib';
import {capture,fixture} from '../scripts/http-golden.mjs';
import {installPackedCli,startLoggingServer} from './support/packed-cli.mjs';

const {cases}=JSON.parse(await readFile(fixture,'utf8'));
let cli,captured;
// The certificate of the golden record comes from the openssl program.
const skip=process.platform!=='linux';
before(async()=>{
  if(skip)return;
  cli=await installPackedCli();
  captured=await capture(cli.dist);
},{timeout:135000});
after(()=>cli?.remove());

// Saved totals: every saved row without its times and durations, as in the golden record.
async function savedTotals(directory){
  const totals=new Map();
  for(const file of await readdir(directory)){
    if(!/^maxoperf-(kpis|errors)\..*ldjson$/.test(file))continue;
    for(const line of (await readFile(join(directory,file),'utf8')).split('\n').filter(Boolean)){
      const row=JSON.parse(line);
      const key=JSON.stringify([file.split('.')[0],...['scenario_ref','executor','label','sample_kind','step_label',
        'outcome','responseCode','responseMessage','errorType'].map(name=>row[name])]);
      totals.set(key,(totals.get(key)??0)+(row.count??row.sample_count??0));
    }
  }
  return [...totals].sort(([a],[b])=>a.localeCompare(b)).map(([key,count])=>[...JSON.parse(key),count]);
}

/** Runs one project with the installed command and compares its requests and saved totals with a golden case. */
async function command(t,name,prepare,{respond,args=[],env,unordered}={}){
  const server=await startLoggingServer(respond);
  t.after(()=>server.close());
  const directory=await mkdtemp(join(cli.root,'project-'));
  const file=await prepare(directory,server.url);
  await cli.run(['run',file,'--output',join(directory,'results'),...args],{cwd:directory,env:env?.(server.url)});
  const sorted=rows=>unordered?[...rows].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))):rows;
  assert.deepStrictEqual(sorted(server.log()),sorted(cases[name].requests),'requests');
  assert.deepStrictEqual(await savedTotals(join(directory,'results')),cases[name].totals,'saved totals');
}

test('S03 golden journeys through the packed package',{skip},async t=>{
  assert.deepEqual(Object.keys(captured),Object.keys(cases),'the case list and the record differ');
  for(const [name,expected] of Object.entries(cases))
    await t.test(name,{skip:name==='encoding: zstd'&&!zlib.createZstdDecompress},()=>assert.deepStrictEqual(captured[name],expected));
});

const written={
  'body: json':{method:'POST',json:{name:'é',list:[1,true,null]}},
  'body: form':{method:'POST',form:{a:'x y&=é',b:2}},
  'headers: mixed case order':{headers:{'X-Zed':'1','B-b':'2',Authorization:'Bearer token-value','a-A':'4'}},
};
for(const [name,fields] of Object.entries(written))test('S03 packed command: '+name,{skip,timeout:40000},t=>
  command(t,name,async(directory,url)=>{
    const file=join(directory,'journey.yaml');
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'golden',executor:'http',concurrency:1,iterations:1}],
      scenarios:{golden:{steps:[{request:{url:url+'/',...fields}}]}}}));
    return file;
  }));

function library(req){
  const json=value=>({headers:{'content-type':'application/json'},body:JSON.stringify(value)});
  if(req.url==='/api/catalog')return json({'book.list':[{'catalog number':17,'in stock':true}]});
  if(req.url==='/api/books')return json({books:[{id:17}]});
  return {headers:{'content-type':'text/html'},body:'<title>Library</title><button>Reserve book</button><output>Available</output>'};
}
const token='golden-token';
const examples={
  'journey/quoted-fields.yaml':{},
  'journey/retry.yaml':{respond:(req,n)=>n?{}:{status:503}},
  'journey/outputs.yaml':{},
  'journey/datasets.yaml':{unordered:true},
  'secret-binding/catalog.yaml':{args:['--env','SITE','--secret','CATALOG_TOKEN'],env:url=>({SITE:url,CATALOG_TOKEN:token})},
  'guided/secrets.yaml':{args:['--env','LIBRARY_URL','--secret','API_TOKEN'],env:url=>({LIBRARY_URL:url,API_TOKEN:token})},
};
for(const [name,options] of Object.entries(examples))test('S12 packed command: examples/'+name,{skip,timeout:40000},t=>
  command(t,'example: '+name,async(directory,url)=>{
    const source=resolve('examples',name),file=join(directory,name.split('/').at(-1));
    await writeFile(file,(await readFile(source,'utf8')).replaceAll('http://127.0.0.1:41417',url));
    if(name==='journey/outputs.yaml')await cp(join(dirname(source),'flows'),join(directory,'flows'),{recursive:true});
    return file;
  },{respond:library,...options}));

// The command cannot load a plugin from a journey, so the lifecycle plugin runs through the installed library.
test('S12 the lifecycle plugin sees the same events',{skip},()=>
  assert.deepStrictEqual(captured['feature: lifecycle plugin'],cases['feature: lifecycle plugin']));

// In a browser scenario only the request steps use this request path. Page traffic is the browser's own.
const chrome=process.env.MINIPERF_TEST_CHROME;
test('a Playwright scenario sends its request steps itself and leaves page traffic to the browser',
  {skip:skip||(!chrome&&'Set MINIPERF_TEST_CHROME to a Chrome executable'),timeout:60000},async t=>{
    const server=await startLoggingServer(()=>({headers:{'content-type':'text/html'},body:'<link rel="icon" href="data:,"><h1>Library</h1>'}));
    t.after(()=>server.close());
    const directory=await mkdtemp(join(cli.root,'browser-')),file=join(directory,'journey.yaml');
    await writeFile(file,JSON.stringify({version:1,browser:{executablePath:chrome},
      execution:[{scenario:'golden',executor:'journey',concurrency:1,iterations:1}],
      scenarios:{golden:{steps:[{go:server.url+'/page'},{request:{url:server.url+'/items',status:200}}]}}}));
    // A browser path in a project needs consent.
    await cli.run(['run',file,'--trust-tools','--output',join(directory,'results')],{cwd:directory});
    const sent=path=>server.log().find(lines=>lines[1].startsWith('GET '+path+' '));
    assert.ok(sent('/page').some(line=>/^user-agent: Mozilla/i.test(line)),sent('/page').join('\n'));
    assert.deepStrictEqual(sent('/items'),['A','GET /items HTTP/1.1','host: 127.0.0.1:{A}','connection: keep-alive','accept: */*',
      'accept-language: *','sec-fetch-mode: cors','user-agent: undici','accept-encoding: gzip, deflate','','']);
  });
