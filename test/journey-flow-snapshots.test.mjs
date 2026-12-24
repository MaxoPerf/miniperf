// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm,readdir,symlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import * as sdk from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

async function fixture(t){
  const root=await mkdtemp(join(process.cwd(),'.snapshot-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml');
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'project','pin-flows',...args,'--json'],{cwd:root})).stdout);
  const write=(name,body)=>writeFile(join(root,name),body);
  await mkdir(join(root,'flows'));
  await write('miniperf.yaml',[
    '# preserve this line',
    'pages: {shop: page.yaml}',
    'scenarios:',
    '  old: # mobile',
    '    steps: [{use: login}]',
    '  next: {steps: [{use: login}]} # desktop',
    ''
  ].join('\n'));
  await write('flows/login.yaml','instructions: [./guide.md]\nsteps: [{use: ./form.yaml}]');
  await write('flows/guide.md','Check availability');
  await write('flows/form.yaml','steps: [{click: shop.buy}, {ai: "Click #finish"}]');
  await write('page.yaml','elements: {buy: {css: "#first"}}');
  return {root,file,cli,write};
}

test('pin two scenario consumers, upgrade just one, remove upstream and replay the portable bundle',async t=>{
  const {root,file,cli,write}=await fixture(t);
  const signal=new AbortController().signal;
  const before=await readFile(file,'utf8');
  const preview=await cli('--scenario','old');
  assert.equal(await readFile(file,'utf8'),before);
  assert.deepEqual(preview.added,['flows/form.yaml','flows/guide.md','flows/login.yaml','page.yaml']);
  assert.doesNotMatch(JSON.stringify(preview),/availability|#first/);
  const old=await cli('--scenario','old','--apply','--revision',preview.revision);
  assert.equal(old.snapshot,preview.snapshot);
  const next=await sdk.previewFlowSnapshot(file,'next');
  assert.equal(next.snapshot,old.snapshot);
  await sdk.pinJourneyFlows(file,'next',next.revision);
  const pinned=await readFile(file,'utf8');
  assert.match(pinned,/# preserve this line/);
  assert.match(pinned,/old: # mobile/);
  assert.match(pinned,/# desktop/);
  assert.equal(parse(pinned).scenarios.old.flowSnapshot,old.snapshot);
  await sdk.compileJourney(file,{signal,provider:reader});
  await write('page.yaml','elements: {buy: {css: "#second"}}');
  await sdk.compileJourney(file,{signal,frozen:true});
  const update=await cli('--scenario','next');
  assert.deepEqual(update.changed,['page.yaml']);
  const review=await cli('--scenario','next','--show-source');
  assert.equal(review.revision,update.revision);
  assert.deepEqual(review.sources,[{path:'page.yaml',before:'elements: {buy: {css: "#first"}}',after:'elements: {buy: {css: "#second"}}'}]);
  assert.equal(update.previous,old.snapshot);
  assert.notEqual(update.snapshot,old.snapshot);
  await cli('--scenario','next','--apply','--revision',update.revision);
  await sdk.compileJourney(file,{signal,frozen:true,scenario:'old'});
  await assert.rejects(sdk.compileJourney(file,{signal,frozen:true,scenario:'next'}),/drift|stale/);
  await sdk.compileJourney(file,{signal,scenario:'next',provider:reader});
  await rm(join(root,'flows'),{recursive:true});
  await rm(join(root,'page.yaml'));
  await sdk.compileJourney(file,{signal,frozen:true});
  const bundle=join(root,'bundle.json');
  const {revision}=sdk.previewJourneyBundle(file);
  await sdk.packJourney(file,bundle,revision);
  const copy=join(root,'copy');
  await sdk.unpackJourney(bundle,copy,revision);
  await sdk.compileJourney(join(copy,'miniperf.yaml'),{signal,frozen:true});
  const rollback=await cli('--scenario','next','--restore',old.snapshot);
  await cli('--scenario','next','--restore',old.snapshot,'--apply','--revision',rollback.revision);
  assert.equal(await readFile(file,'utf8'),pinned);
});

test('replay unchanged pins for EUX and Vario consumers after a page map change, one update and upstream deletion',async t=>{
  const {root,file,write}=await fixture(t);
  const signal=new AbortController().signal;
  await write('miniperf.yaml',[
    'pages: {shop: page.yaml}',
    'scenarios:',
    ...['eux','vario'].flatMap(name=>[`  ${name}:`,'    steps: [{use: login}]']),
    ''
  ].join('\n'));
  const pins={};
  for(const name of ['eux','vario']){
    const preview=await sdk.previewFlowSnapshot(file,name);
    pins[name]=(await sdk.pinJourneyFlows(file,name,preview.revision),preview.snapshot);
  }
  assert.equal(pins.eux,pins.vario);
  await sdk.compileJourney(file,{signal,provider:reader});
  await write('page.yaml','elements: {buy: {css: "#second"}}');
  const update=await sdk.previewFlowSnapshot(file,'eux');
  assert.notEqual(update.snapshot,pins.eux);
  await sdk.pinJourneyFlows(file,'eux',update.revision);
  await sdk.compileJourney(file,{signal,scenario:'eux',provider:reader});
  await rm(join(root,'flows'),{recursive:true});
  await rm(join(root,'page.yaml'));
  const config=parse(await readFile(file,'utf8'));
  assert.equal(config.scenarios.vario.flowSnapshot,pins.vario);
  assert.notEqual(config.scenarios.eux.flowSnapshot,pins.vario);
  for(const scenario of ['eux','vario']) await sdk.compileJourney(file,{signal,frozen:true,scenario});
});

test('reject a stale review, altered snapshot contents and symlinked storage',async t=>{
  const {root,file,write}=await fixture(t);
  const original=await readFile(file,'utf8');
  const {revision}=await sdk.previewFlowSnapshot(file,'old');
  await write('flows/guide.md','changed');
  await assert.rejects(sdk.pinJourneyFlows(file,'old',revision),/review|revision/i);
  assert.equal(await readFile(file,'utf8'),original);
  const fresh=await sdk.previewFlowSnapshot(file,'old');
  await mkdir(join(root,'another'));
  await symlink(join(root,'another'),join(root,'flow-snapshots'),'dir');
  await assert.rejects(sdk.pinJourneyFlows(file,'old',fresh.revision),/snapshot/i);
  assert.deepEqual(await readdir(join(root,'another')),[]);
  await rm(join(root,'flow-snapshots'));
  await sdk.pinJourneyFlows(file,'old',fresh.revision);
  const dir=join(root,'flow-snapshots',fresh.snapshot);
  const content=(await readdir(dir)).find(name=>name.endsWith('.txt'));
  await writeFile(join(dir,content),'changed');
  assert.throws(()=>sdk.planJourney(file),/snapshot|digest/i);
});

for(const source of ['browser','ai.compiled']){
test('Chrome clicks the reviewed page-map target for each consumer in a clean restored checkout via '+source,
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:60000},async t=>{
  const {createServer}=await import('node:http');
  const hits=[];
  const server=createServer((req,res)=>{
    if(req.url==='/first'||req.url==='/second') hits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(req.url==='/'?
      '<a id="first" href="/first">Original</a><a id="second" href="/second">Updated</a>':
      '<button id="finish">Finish</button>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const {root,file,write}=await fixture(t);
  const {stringify}=await import('yaml');
  if(source==='ai.compiled')await write('flows/form.yaml',stringify({steps:[
    {ai:{action:'act',instruction:'Choose item',compiled:{click:'shop.buy'}}},
    {ai:'Click #finish'}
  ]}));
  const doc=parse(await readFile(file,'utf8'));
  doc.browser={executablePath:process.env.MINIPERF_TEST_CHROME};
  for(const s of Object.values(doc.scenarios)) s.steps.unshift({go:'http://127.0.0.1:'+server.address().port+'/'});
  await write('miniperf.yaml',stringify(doc));
  for(const scenario of ['old','next']){
    const {revision}=sdk.previewFlowSnapshot(file,scenario);
    await sdk.pinJourneyFlows(file,scenario,revision);
  }
  await rm(join(root,'flows'),{recursive:true});
  await write('page.yaml','elements: {buy: {locators: [{by: id, value: absent}, {by: id, value: second}]}}');
  const repair=sdk.previewPageElement(file,'next','shop.buy');
  await sdk.pinPageElement(file,'next','shop.buy',repair.revision);
  const signal=AbortSignal.timeout(45000);
  await sdk.compileJourney(file,{signal,provider:reader});
  await rm(join(root,'page.yaml'));
  const archive=join(root,'bundle.json'),copy=join(root,'restored');
  const {revision}=sdk.previewJourneyBundle(file);
  await sdk.packJourney(file,archive,revision);
  await sdk.unpackJourney(archive,copy,revision);
  for(const scenario of ['old','next']){
    const report=await sdk.runJourney(join(copy,'miniperf.yaml'),{
      signal,scenario,frozen:true,trustTools:true,directory:join(copy,'out-'+scenario)
    });
    assert.equal(report.completed,1);
  }
  assert.deepEqual(hits,['/first','/second']);
});
}

test('review a single page repair with deleted flow sources and reject revision substitution',async t=>{
  const {root,file,cli,write}=await fixture(t);
  const review=(...args)=>cli('--scenario','old','--only','page.yaml',...args);
  await assert.rejects(review(),/existing pinned/);
  const original=sdk.previewFlowSnapshot(file,'old');
  await sdk.pinJourneyFlows(file,'old',original.revision);
  await write('page.yaml','elements: {buy: {css: "#fixed"}}');
  const full=sdk.previewFlowSnapshot(file,'old');
  const preview=await review();
  assert.equal(preview.snapshot,full.snapshot);
  assert.notEqual(preview.revision,full.revision);
  await assert.rejects(review('--apply','--revision',full.revision),/revision/);
  await assert.rejects(review('--restore',original.snapshot),/without --restore/);
  await rm(join(root,'flows'),{recursive:true});
  const diff=await review('--show-source');
  assert.deepEqual(diff.changed,['page.yaml']);
  assert.equal(diff.sources.length,1);
  assert.match(diff.sources[0].before,/#first/);
  assert.match(diff.sources[0].after,/#fixed/);
  await write('page.yaml','elements: {buy: {css: "#new"}}');
  await assert.rejects(review('--apply','--revision',preview.revision),/revision/);
  const fresh=sdk.previewFlowSnapshot(file,'old',undefined,'page.yaml');
  const pinned=await review('--apply','--revision',fresh.revision);
  await rm(join(root,'page.yaml'));
  assert.equal(pinned.snapshot,fresh.snapshot);
  assert.deepEqual(pinned.files.filter(f=>f.path!=='page.yaml'),original.files.filter(f=>f.path!=='page.yaml'));
  await sdk.compileJourney(file,{scenario:'old',signal:new AbortController().signal,provider:reader});
});

test('one-file pin cannot expand the reviewed dependency graph',async t=>{
  const {file,write}=await fixture(t);
  const first=sdk.previewFlowSnapshot(file,'old');
  await sdk.pinJourneyFlows(file,'old',first.revision);
  const original=await readFile(file,'utf8');
  await write('flows/form.yaml','steps: [{use: ./unreviewed.yaml}]');
  await write('flows/unreviewed.yaml','steps: [{click: shop.buy}]');
  assert.throws(()=>sdk.previewFlowSnapshot(file,'old',undefined,'flows/form.yaml'),/immutable pin/);
  assert.throws(()=>sdk.previewFlowSnapshot(file,'old',undefined,'../other'),/existing pinned/);
  assert.equal(await readFile(file,'utf8'),original);
});

// feature: cliFlags/element
test('repair one referenced element inside a nested flow without adopting unrelated locator or page changes',async t=>{
  const {root,file,cli,write}=await fixture(t);
  await write('flows/form.yaml','steps: [{click: shop.buy}, {click: shop.cancel}, {click: shop.buy}, {click: {css: "#manual"}}]');
  await write('page.yaml','match: {title: Original}\nelements: {buy: {css: "#first"}, cancel: {css: "#stay"}, unused: {css: "#unused"}}');
  const original=sdk.previewFlowSnapshot(file,'old');
  await sdk.pinJourneyFlows(file,'old',original.revision);
  await rm(join(root,'flows'),{recursive:true});
  const update=(css)=>write('page.yaml','match: {title: Changed}\nelements: {buy: {css: "'+css+'"}, cancel: {css: "#unreviewed"}}');
  await update('#fixed');
  const review=(...args)=>cli('--scenario','old','--element','shop.buy',...args);
  const preview=await review();
  assert.equal(preview.element,'shop.buy');
  assert.equal(preview.uses,2);
  assert.notEqual(preview.stamp,preview.previousStamp);
  const uses=()=>sdk.planJourney(file,{scenario:'old',explain:true})[0].pageUses;
  const before=uses();
  assert.deepEqual(before.map(x=>x.target),['shop.buy','shop.cancel','shop.buy']);
  assert.equal(before[0].stamp,preview.previousStamp);
  assert.deepEqual(preview.changed,['page.yaml']);
  assert.doesNotMatch(JSON.stringify(preview),/#first|#fixed|#stay|#unreviewed/);
  const [change]=(await review('--show-source')).sources;
  assert.deepEqual(parse(change.after),{...parse(change.before),elements:{...parse(change.before).elements,buy:{css:'#fixed'}}});
  assert.equal(sdk.previewFlowSnapshot(file,'old',undefined,undefined,'shop.buy').revision,preview.revision);
  await assert.rejects(review('--only','page.yaml'),/element/);
  await assert.rejects(review('--restore',original.snapshot),/element/);
  await assert.rejects(cli('--scenario','old','--element','shop.unused'),/referenced/);
  await assert.rejects(cli('--scenario','old','--only','page.yaml','--apply','--revision',preview.revision),/revision/);
  await update('#stale');
  await assert.rejects(review('--apply','--revision',preview.revision),/revision/);
  await write('page.yaml','elements: {buy: {css: "#fixed", value: "unexpected"}}');
  await assert.rejects(review(),/selector/);
  for(const entry of ['{by: id, value: ""}','{by: script, value: bad}','{by: css, value: "#ok", code: bad}']){
    await write('page.yaml','elements: {buy: {locators: ['+entry+']}}');
    assert.throws(()=>sdk.previewPageElement(file,'old','shop.buy'),/fallback selectors/);
  }
  await update('#fixed');
  await review('--apply','--revision',preview.revision);
  assert.deepEqual((await review()).changed,[]);
  assert.equal(uses()[0].stamp,preview.stamp);
  assert.deepEqual(uses()[1],before[1]);
  assert.equal(parse(await readFile(file,'utf8')).scenarios.next.flowSnapshot,undefined);
  await rm(join(root,'page.yaml'));
  const restored=sdk.previewFlowSnapshot(file,'old',original.snapshot);
  await sdk.pinJourneyFlows(file,'old',restored.revision,original.snapshot);
  assert.equal(parse(await readFile(file,'utf8')).scenarios.old.flowSnapshot,original.snapshot);
});

// integration feature: projectKeys/instructions scenarioKeys/instructions aiKeys/instructions
test('page updates cannot silently change instructions or a different page binding',async t=>{
  const {file,write}=await fixture(t);
  for(const extra of ['instructions: [page.yaml]\n','']){
    await write('miniperf.yaml',extra+'pages: {shop: page.yaml, cart: ./page.yaml}\nscenarios: {main: {steps: [{click: shop.buy}'+(extra?'':',{click: cart.buy}')+']}}');
    const review=sdk.previewFlowSnapshot(file,'main');
    await sdk.pinJourneyFlows(file,'main',review.revision);
    assert.throws(()=>sdk.previewPageElement(file,'main','shop.buy'),/another binding/);
    assert.throws(()=>sdk.previewPageElement(file,'main',undefined),/element/);
    await assert.rejects(sdk.pinPageElement(file,'main',undefined,review.revision),/element/);
  }
});

test('named selector updates support spaces and localized page names',async t=>{
  const {file,write}=await fixture(t);
  await write('miniperf.yaml','pages: {Bibliothèque: page.yaml}\nscenarios: {main: {steps: [{click: Bibliothèque.Acheter maintenant}]}}');
  await write('page.yaml','elements: {Acheter maintenant: {role: button, name: Acheter}}');
  const review=sdk.previewFlowSnapshot(file,'main');
  await sdk.pinJourneyFlows(file,'main',review.revision);
  await write('page.yaml','elements: {Acheter maintenant: {role: button, name: Commander}}');
  const result=sdk.previewPageElement(file,'main','Bibliothèque.Acheter maintenant');
  assert.equal(result.uses,1);
  assert.notEqual(result.previousStamp,result.stamp);
});

// feature: cliFlags/restore
test('restore nested workspace sources, repair a local page for one consumer and replay the packed project offline',async t=>{
  const {root,file,cli,write}=await fixture(t);
  const {describePins,hashBytes,saveSnapshot}=await import('../dist/journey/flow-storage.js');
  const login='maxoperf://team@3/flows/login.yaml';
  const form='maxoperf://team@3/flows/form.yaml';
  const guide='maxoperf://team@3/guide.md';
  const pins=Object.fromEntries(Object.entries({
    [login]:'instructions: [../guide.md]\nsteps: [{use: ./form.yaml}]',
    [form]:'steps: [{click: shop.buy}, {ai: "Click #finish"}]',
    [guide]:'Check availability',
    'page.yaml':await readFile(join(root,'page.yaml'),'utf8')
  }).map(([path,content])=>[path,{content,sha256:hashBytes(content)}]));
  await write('miniperf.yaml',(await readFile(file,'utf8')).replaceAll('use: login','use: '+login));
  await rm(join(root,'flows'),{recursive:true});
  await saveSnapshot(root,pins);
  const {snapshot}=describePins(pins);
  for(const name of ['old','next']){
    const args=['--scenario',name,'--restore',snapshot];
    const review=await cli(...args);
    assert.deepEqual(review.added,Object.keys(pins).sort());
    await cli(...args,'--apply','--revision',review.revision);
  }
  await write('page.yaml','elements: {buy: {css: "#updated"}}');
  const review=sdk.previewPageElement(file,'next','shop.buy');
  await sdk.pinPageElement(file,'next','shop.buy',review.revision);
  await rm(join(root,'page.yaml'));
  const signal=AbortSignal.timeout(30000);
  await sdk.compileJourney(file,{signal,provider:reader});
  const archive=join(root,'bundle.json'),copy=join(root,'restored');
  const {revision}=sdk.previewJourneyBundle(file);
  await sdk.packJourney(file,archive,revision);
  await sdk.unpackJourney(archive,copy,revision);
  const restored=join(copy,'miniperf.yaml');
  await sdk.compileJourney(restored,{signal,frozen:true});
  const plans=sdk.planJourney(restored,{explain:true});
  const {inspectServer}=await import('../scripts/agent-tools.mjs');
  await inspectServer(copy,[],async client=>{
    const resolve=()=>client.callTool({name:'flow_resolve',arguments:{path:'miniperf.yaml'}});
    const reply=await resolve();
    assert.equal(reply.isError,undefined,reply.content[0].text);
    assert.doesNotMatch(reply.content[0].text,/Check availability|#finish/);
    const {scenarios}=JSON.parse(reply.content[0].text);
    assert.deepEqual(scenarios.map(s=>s.flowSnapshot),[snapshot,review.snapshot]);
    await rm(join(copy,'flow-snapshots',snapshot,pins[form].sha256+'.txt'));
    assert.equal((await resolve()).isError,true);
  });
  assert.deepEqual(plans.map(plan=>plan.flowSnapshot),[snapshot,review.snapshot]);
  assert.deepEqual(plans.map(plan=>plan.pageUses[0].stamp),[review.previousStamp,review.stamp]);
  for(const plan of plans){
    assert.deepEqual(plan.resolution[0].source.calls,[login,form]);
    assert.equal(plan.resolution[0].guidance[0].file,guide);
  }
});

test('review an older external snapshot offline and accept only verified path changes in a fresh copy',async t=>{
  const {root,file,cli,write}=await fixture(t);
  const {describePins,hashBytes,saveSnapshot}=await import('../dist/journey/flow-storage.js');
  const login='maxoperf://team@3/flows/login.yaml';
  const form='maxoperf://team@3/flows/form.yaml';
  const text='steps: [{ai: "Click #private"}]';
  const pin=content=>({content,sha256:hashBytes(content)});
  const oldGuide='maxoperf:/team@3/guide.md',guide='maxoperf://team@3/guide.md';
  const instruction=pin('Private guidance');
  const parent=pin('instructions: [../guide.md]\nsteps: [{use: form}]');
  const stage=async pins=>{
    await saveSnapshot(root,pins);
    return describePins(pins).snapshot;
  };
  const old=await stage({[login]:parent,'flows/form.yaml':pin(text),[oldGuide]:instruction});
  const fixed=await stage({[login]:parent,[form]:pin(text),[guide]:instruction});
  const altered=await stage({[login]:parent,[form]:pin(text+' '),[guide]:instruction});
  const original='# Keep this comment\nscenarios: {main: {flow-snapshot: "'+old+'", steps: [{use: '+login+'}]}}\n';
  await write('original.yaml',original);
  await write('miniperf.yaml',original);
  await rm(join(root,'flows'),{recursive:true});
  assert.throws(()=>sdk.planJourney(file),/Missing immutable pin/);
  const review=(before,after)=>promisify(execFile)(process.execPath,[
    resolve('examples/api/journey/review-flow-migration.mjs'),file,'main',before,after
  ]);
  await assert.rejects(review(altered,fixed),/previous snapshot/);
  await assert.rejects(review(old,altered),/content/);
  const {stdout}=await review(old,fixed);
  assert.doesNotMatch(stdout,/private/i);
  const result=JSON.parse(stdout);
  assert.deepEqual(result.moves,[{from:'flows/form.yaml',to:form},{from:oldGuide,to:guide}]);
  assert.equal(await readFile(file,'utf8'),original);
  const args=['--scenario','main','--restore',fixed];
  assert.equal((await cli(...args)).revision,result.revision);
  await cli(...args,'--apply','--revision',result.revision);
  assert.equal(await readFile(file,'utf8'),original.replace(old,fixed));
  assert.equal(await readFile(join(root,'original.yaml'),'utf8'),original);
  const signal=AbortSignal.timeout(30000);
  await sdk.compileJourney(file,{signal,provider:reader});
  const archive=join(root,'new.json'),copy=join(root,'restored');
  const {revision}=sdk.previewJourneyBundle(file);
  await sdk.packJourney(file,archive,revision);
  await sdk.unpackJourney(archive,copy,revision);
  const restored=join(copy,'miniperf.yaml');
  await sdk.compileJourney(restored,{signal,frozen:true});
  assert.deepEqual(sdk.planJourney(restored,{explain:true})[0].resolution[0].source.calls,[login,form]);
  await write('miniperf.yaml',original);
  await write('flow-snapshots/'+fixed+'/'+hashBytes(text)+'.txt','corrupt');
  await assert.rejects(review(old,fixed),/invalid flow snapshot/);
  assert.equal(await readFile(file,'utf8'),original);
});

// A composite test in MaxoPerf terms: a load member and a browser experience member use one flow.
test('load and browser experience members replay unchanged pins and one upgrades alone',async t=>{
  const {root,file,cli,write}=await fixture(t);
  await write('miniperf.yaml',[
    'pages: {shop: page.yaml}',
    'execution:',
    '  - {scenario: load, concurrency: 3, iterations: 2}',
    '  - {scenario: experience, executor: browser}',
    'scenarios:',
    '  load: {steps: [{use: login}]}',
    '  experience: {steps: [{use: login}]}',
    ''
  ].join('\n'));
  for(const name of ['load','experience']){
    const {revision}=await cli('--scenario',name);
    await cli('--scenario',name,'--apply','--revision',revision);
  }
  const pinned=sdk.planJourney(file,{explain:true}).map(plan=>plan.flowSnapshot);
  await write('flows/login.yaml','steps: [{ai: "Click #next"}]');
  const {revision}=await cli('--scenario','experience');
  await cli('--scenario','experience','--apply','--revision',revision);
  await rm(join(root,'flows'),{recursive:true});
  await rm(join(root,'page.yaml'));
  const plans=sdk.planJourney(file,{explain:true});
  assert.equal(plans[0].flowSnapshot,pinned[0]);
  assert.notEqual(plans[1].flowSnapshot,pinned[1]);
  assert.deepEqual(plans.map(plan=>plan.resolution.length),[1,1]);
  assert.deepEqual(plans.map(plan=>plan.resolution[0].source.calls.length),[2,1]);
  const archive=join(root,'bundle.json'),copy=join(root,'restored');
  const bundle=sdk.previewJourneyBundle(file);
  await sdk.packJourney(file,archive,bundle.revision);
  await sdk.unpackJourney(archive,copy,bundle.revision);
  assert.deepEqual(sdk.planJourney(join(copy,'miniperf.yaml'),{explain:true}).map(plan=>plan.flowSnapshot),
    plans.map(plan=>plan.flowSnapshot));
});

test('Vario load members and an EUX consumer execute their own pins after one update and upstream deletion',async t=>{
  const {createServer}=await import('node:http');
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const {root,file,write}=await fixture(t);
  const base='http://127.0.0.1:'+server.address().port;
  const flow=path=>write('flows/form.yaml',`steps: [{request: {url: "${base}/${path}?by=\${who}"}}]`);
  await write('flows/login.yaml','parameters: {who: string}\nsteps: [{use: ./form.yaml, with: {who: "${who}"}}]');
  await flow('old');
  await write('miniperf.yaml',[
    'execution:',
    '  - {scenario: vario, iterations: 1}',
    '  - {scenario: eux, iterations: 1}',
    'scenarios:',
    ...['vario','eux'].map(name=>`  ${name}: {steps: [{use: login, with: {who: ${name}}}]}`),
    ''
  ].join('\n'));
  for(const name of ['vario','eux']){
    const {revision}=await sdk.previewFlowSnapshot(file,name);
    await sdk.pinJourneyFlows(file,name,revision);
  }
  await flow('new');
  const {revision}=await sdk.previewFlowSnapshot(file,'eux');
  await sdk.pinJourneyFlows(file,'eux',revision);
  await rm(join(root,'flows'),{recursive:true});
  const signal=AbortSignal.timeout(20000);
  await sdk.compileJourney(file,{signal,provider:reader});
  for(const scenario of ['vario','eux']){
    const report=await sdk.runJourney(file,{signal,scenario,frozen:true,directory:join(root,'out-'+scenario)});
    assert.equal(report.completed,1);
  }
  assert.deepEqual(hits,['/old?by=vario','/new?by=eux']);
});
