// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

const run = promisify(execFile);
const cli = resolve('dist/cli.js');
const bundle = process.env.MINIPERF_GATLING_PROJECT;
const live = {timeout:90_000, skip:bundle ? false : 'requires the offline Gatling Maven bundle'};

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'gatling-feeders-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'temp'));
  const hits=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    hits.push({url:req.url,header:req.headers['x-fixture'],body:Buffer.concat(chunks).toString()});
    res.end('received');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  async function launch(id,scenario,iterations=1){
    const artifacts=join(root,id);
    await writeFile(join(root,'run.yml'),stringify({
      settings:{'artifacts-dir':artifacts}, modules:{gatling:{path:bundle ? join(bundle,'mvnw') : 'missing-mvn'}},
      execution:[{executor:'gatling',scenario:'shop',iterations}], scenarios:{shop:{'default-address':'http://127.0.0.1:'+server.address().port,...scenario}},
    }));
    let code=0,output='';
    try{const p=await run(process.execPath,[cli,'-n','run.yml'],{cwd:root,env:{...process.env,TMPDIR:join(root,'temp')},timeout:60000});output=p.stdout+p.stderr;}
    catch(error){code=error.code;output=String(error.stdout)+String(error.stderr);}
    assert.deepEqual(await readdir(join(root,'temp')),[]);
    return {code,output,artifacts};
  }
  return {root,hits,launch};
}

test('generated Gatling uses two feeder rows per iteration with circular replay, runtime variables and native labels',live,async t=>{
  const {root,hits,launch}=await fixture(t);
  const csv='sku,note\r\nblue,"first, item"\r\ngreen,"second ""quoted"" item"\r\n';
  await writeFile(join(root,'inventory.csv'),csv);
  await writeFile(join(root,'zones.tsv'),'zone\tcheck\nwest\treceived\neast\treceived\n');
  const spec={'data-sources':['inventory.csv',{path:'zones.tsv',delimiter:'tab',loop:true}],
    headers:{'X-fixture':'${zone}-#{sku}'},
    requests:[{'set-variables':{operation:'order'}},{method:'POST',url:'/items/${sku}?action=#{operation}',
      label:'${operation} #{sku}',body:'${note}',assert:[{contains:'#{check}'}]},
      {method:'POST',url:'/confirm',label:'confirmation',body:{sku:'#{sku}',zone:'${zone}'}}]};
  const {code,output,artifacts}=await launch('records',spec,3);
  assert.equal(code,0,output);
  assert.deepEqual(hits,[
    {url:'/items/blue?action=order',header:'west-blue',body:'first, item'},
    {url:'/confirm',header:'west-blue',body:'sku=blue&zone=west'},
    {url:'/items/green?action=order',header:'east-green',body:'second "quoted" item'},
    {url:'/confirm',header:'east-green',body:'sku=green&zone=east'},
    {url:'/items/blue?action=order',header:'west-blue',body:'first, item'},
    {url:'/confirm',header:'west-blue',body:'sku=blue&zone=west'},
  ]);
  assert.equal(await readFile(join(root,'inventory.csv'),'utf8'),csv);
  const rows=(await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  for(const [name,count] of [['order blue',2],['order green',1],['confirmation',3]]){
    assert.equal(rows.filter(r=>r.sample_kind==='transaction'&&r.label===name&&r.outcome==='passed').reduce((n,r)=>n+r.count,0),count);
  }
});

test('generated Gatling finite feeder exhausts after exactly two rows',live,async t=>{
  const {root,hits,launch}=await fixture(t);
  await writeFile(join(root,'queue.csv'),'code;name\n1;red\n2;green\n');
  const {code,output}=await launch('queue',{'data-sources':[{path:'queue.csv',delimiter:';',loop:false}],requests:['/queue/${code}/#{name}']},3);
  assert.notEqual(code,0,output);
  assert.match(output,/exhausted its queue/i);
  assert.deepEqual(hits.map(hit=>hit.url),['/queue/1/red','/queue/2/green']);
  await writeFile(join(root,'malformed.csv'),'code,name,"unused, column"\n1,red,other\n2\n');
  const malformed=await launch('malformed',{'data-sources':['malformed.csv'],requests:['/invalid/${code}/#{name}']},2);
  assert.notEqual(malformed.code,0,malformed.output);
  assert.match(malformed.output,/row missing session variable name/i);
  assert.deepEqual(hits.map(hit=>hit.url),['/queue/1/red','/queue/2/green','/invalid/1/red']);
  const unused=await launch('unused',{'data-sources':['malformed.csv'],requests:['/used/#{code}']},2);
  assert.equal(unused.code,0,unused.output);
  assert.deepEqual(hits.slice(-2).map(hit=>hit.url),['/used/1','/used/2']);
});

test('generated Gatling validates feeder files, schemas and variable references before HTTP',async t=>{
  const {root,hits,launch}=await fixture(t);
  await writeFile(join(root,'empty.csv'),'code\n');
  await writeFile(join(root,'broken-header.csv'),'"unclosed\nx,y\n');
  await writeFile(join(root,'valid.csv'),'code\nx\n');
  for(const [id,source,url,message] of [
    ['missing','no-fixture.csv','/never',/no-fixture\.csv/],
    ['directory','temp','/never',/regular file/i],
    ['norows','empty.csv','/never',/no data rows/i],
    ['broken','broken-header.csv','/never',/unclosed quote/i],
    ['unknown','valid.csv','/never/${notDefined}',/notDefined/],
    ['grammar','valid.csv','/never/#{code.size()}',/unsupported.*expression/i],
    ['bad-option',{path:'valid.csv',random:true},'/never',/random/],
  ]){
    const {code,output}=await launch(id,{'data-sources':[source],requests:[url]});
    assert.notEqual(code,0);
    assert.match(output,message);
  }
  assert.deepEqual(hits,[]);
});
