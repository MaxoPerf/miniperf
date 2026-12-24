// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {XMLParser, XMLValidator} from 'fast-xml-parser';
import {compileConfig} from '../dist/config.js';
import {jmeterRequestTree} from '../dist/executors/jmeter-dsl.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const url='http://127.0.0.1/';
const parse=async scenario=>(await compileConfig(['test.yaml'],{readSource:async path=>({path,
  content:JSON.stringify({scenarios:{shop:scenario}})})})).config.scenarios.shop;
const standard={'http-defaults':'standard',requests:[url]};

test('standard HTTP settings resolve once per group with independent manager and sampler overrides',async()=>{
  const xml=jmeterRequestTree(standard);
  assert.equal(XMLValidator.validate('<hashTree>'+xml+'</hashTree>'),true);
  const group=new XMLParser({ignoreAttributes:false}).parse('<hashTree>'+xml+'</hashTree>').hashTree;
  for(const [key,manager] of [['store-cookie','CookieManager'],['store-cache','CacheManager'],['use-dns-cache-mgr','DNSCacheManager']]){
    assert.ok(group[manager],manager);
    const off=jmeterRequestTree({...standard,[key]:false});
    assert.equal(off.includes('<'+manager+' '),false);
    assert.equal((off.match(/<(CacheManager|CookieManager|DNSCacheManager) /g)??[]).length,2);
  }
  for(const key of ['connect_timeout','response_timeout'])assert.ok(xml.includes('HTTPSampler.'+key+'">30000<'));
  assert.match(xml,/HTTPSampler.image_parser">true</);
  assert.match(xml,/HTTPSampler.concurrentDwn">true</);
  assert.match(xml,/HTTPSampler.concurrentPool">4</);
  const camel={httpDefaults:'standard',storeCookie:false,timeout:'2s',contentEncoding:'UTF-8',
    concurrentPoolSize:2,retrieveResourcesRegex:'/icon.*',requests:[{url,timeout:'750ms',contentEncoding:'ISO-8859-1'},{'include-scenario':'extra'}]};
  const resolved=await parse(camel);
  assert.deepEqual(resolved,await parse({'http-defaults':'standard','store-cookie':false,timeout:'2s','content-encoding':'UTF-8',
    'concurrent-pool-size':2,'retrieve-resources-regex':'/icon.*',requests:[{url,timeout:'750ms','content-encoding':'ISO-8859-1'},{'include-scenario':'extra'}]}));
  const tuned=jmeterRequestTree(resolved,{extra:{requests:[url]}});
  assert.doesNotMatch(tuned,/CookieManager/);
  const local=jmeterRequestTree(resolved,{extra:{timeout:'4s','retrieve-resources':false,requests:[url]}});
  assert.equal(local.match(/concurrentPool/g).length,1);
  assert.match(local,/connect_timeout">4000</);
  assert.match(tuned,/contentEncoding">ISO-8859-1<.*connect_timeout">750<.*contentEncoding">UTF-8<.*connect_timeout">2000</s);
  assert.equal(tuned.match(/concurrentPool">2</g).length,2);
  assert.equal(tuned.match(/embedded_url_re">\/icon\.\*</g).length,2);
  assert.doesNotMatch(jmeterRequestTree({...standard,'retrieve-resources':false}),/concurrentDwn|image_parser">true/);
  assert.throws(()=>jmeterRequestTree({...standard,'http-defaults':'other'}),/http-defaults/);
  assert.throws(()=>jmeterRequestTree({...standard,'concurrent-pool-size':-1}),/pool/);
  await assert.rejects(parse({...standard,httpDefaults:'standard'}),/not both/);
});

test('file uploads validate literal paths, form fields and nested aliases',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-upload-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'book.txt'),'bytes');
  const file={path:'book.txt',param:'part'};
  const tree=leaf=>jmeterRequestTree({requests:[{url,method:'POST',...leaf}]},{},{projectDir:dir});
  const xml=tree({uploadFiles:[file],bodyFile:'missing'});
  assert.match(xml,/File.paramname">part<.*File.mimetype">text\/plain</s);
  assert.equal(xml,tree({'upload-files':[file],'body-file':'missing'}));
  assert.doesNotMatch(tree({method:'GET',bodyFile:'missing'}),/HTTPFileArg/);
  for(const item of [{path:'book.txt'},{...file,path:'missing'},{...file,param:'a\nb'},{...file,mimeType:'bad'}, {...file,path:'${secret}'},{...file,unknown:1}])
    assert.throws(()=>tree({uploadFiles:[item]}),/upload-files/);
  assert.throws(()=>tree({uploadFiles:[file],body:'raw'}),/upload-files/);
  assert.throws(()=>tree({uploadFiles:[file],method:'GET'}),/upload-files/);
  await assert.rejects(parse({requests:[{url,uploadFiles:[{...file,mimeType:'text/plain','mime-type':'text/plain'}]}]}),/not both/);
});

test('native JMeter streams binary entities, multipart fields and only selected embedded resources',{
  skip:!process.env.MINIPERF_JMETER_PATH, timeout:45000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-upload-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bytes=Buffer.from([0,255,36,123,49,125,13,10,1]);
  await writeFile(join(dir,'book & cover.bin'),bytes);
  await writeFile(join(dir,'note.txt'),'paper');
  const seen=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const part of req)chunks.push(part);
    seen.push({path:req.url,method:req.method,headers:req.headers,body:Buffer.concat(chunks)});
    if(req.url==='/page')res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':'session=test; Path=/'}).end('<img src="/icon"><img src="/other">');
    else res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const file={path:'book & cover.bin',param:'book',mimeType:'application/x-book'};
  const requests=[
    {url:'/page',bodyFile:'missing'},
    ...['POST','PUT','PATCH','DELETE'].map(method=>({url:'/raw',method,bodyFile:file.path})),
    {url:'/put',method:'PUT',bodyFile:'missing',uploadFiles:[file,{path:'missing'}]},
    {url:'/form',method:'POST',bodyFile:'missing',uploadFiles:[file,{path:'note.txt',param:'note'}],body:{title:'forest'}},
  ];
  const scenario={httpDefaults:'standard',defaultAddress:'http://127.0.0.1:'+server.address().port,retrieveResourcesRegex:'.*/icon',requests};
  const source=join(dir,'plan.yaml');
  await writeFile(source,JSON.stringify({execution:[{executor:'jmeter',scenario:'shop',iterations:1,concurrency:1}],scenarios:{shop:scenario}}));
  const out=join(dir,'out');
  await promisify(execFile)(process.execPath,[cli,'-n',source,'-o','settings.artifactsDir='+out],
    {cwd:dir,env:{...process.env,HOME:dir},signal:t.signal,timeout:35000}).catch(e=>assert.fail(e.stdout+e.stderr+e.message));
  const plan=(await readdir(out,{recursive:true})).find(f=>f.endsWith('generated.jmx'));
  const xml=await readFile(join(out,plan),'utf8');
  assert.match(await readFile(join(out,dirname(plan),'jmeter.log'),'utf8'),/Setting System property: sun\.net\.inetaddr\.ttl=0/);
  assert.equal(XMLValidator.validate(xml),true);
  assert.doesNotMatch(xml,/missing/);
  assert.deepEqual(seen.map(r=>r.path),['/page','/icon','/raw','/raw','/raw','/raw','/put','/form']);
  assert.equal(seen[0].body.length,0);
  assert.deepEqual(seen.slice(2,7).map(r=>r.method),['POST','PUT','PATCH','DELETE','PUT']);
  for(const req of seen.slice(2,7)){
    assert.deepEqual(req.body,bytes);
    assert.equal(req.headers.cookie,'session=test');
  }
  assert.equal(seen[6].headers['content-type'],'application/x-book');
  const form=seen.at(-1);
  assert.match(form.headers['content-type'],/^multipart\/form-data; boundary=/);
  assert.ok(form.body.includes(bytes));
  assert.match(form.body.toString('latin1'),/name="title".*forest.*name="book".*application\/x-book.*name="note".*text\/plain.*paper/s);
});
