import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm,readdir,symlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import * as sdk from '@maxoperf/miniperf';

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
  await sdk.compileJourney(file,{signal});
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
  await sdk.compileJourney(file,{signal,scenario:'next'});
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
  await sdk.compileJourney(file,{signal});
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
  await sdk.compileJourney(file,{scenario:'old',signal:new AbortController().signal});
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
