// Run against a local build served with a static HTTP server.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';

const base=process.argv[2];
const rows=await (await fetch(new URL('/assets/search.json',base))).json();
const destinations=['Get started','Guides','Reference','Examples','Integrations'];
const sections=new Map(rows.map(row=>['/'+row.href,row.destination]));
const local=route=>new URL(route.request().url()).origin===new URL(base).origin?route.continue():route.abort();
const focused=locator=>locator.evaluate(el=>el===document.activeElement);

async function staticNavigation(browser,width,delayed){
  const page=await browser.newPage({viewport:{width,height:900},javaScriptEnabled:delayed});
  page.setDefaultTimeout(5000);
  await page.route('**/*',local);
  const script=Promise.withResolvers();
  await page.route('**/assets/docs.js',async route=>{
    await script.promise;
    await route.fallback();
  });
  try{
    await page.goto(new URL('/library/guide-first-api.html',base).href,{waitUntil:'commit'});
    await page.waitForFunction(()=>document.querySelector('link[href$="docs.css"]')?.sheet!=null);
    if(width<=850)await page.locator('.navToggle').press('Enter');
    const nav=page.locator('.destinations:visible a');
    await nav.first().waitFor();
    assert.deepEqual(await nav.allTextContents(),destinations);
    for(const link of await nav.all()){
      await link.focus();
      assert.ok(await focused(link));
    }
    await page.locator('.mobile-outline summary').press('Enter');
    const jump=page.locator('.mobile-outline nav a').first();
    const hash=await jump.getAttribute('href');
    await jump.press('Enter');
    await page.waitForURL(url=>url.hash===hash,{waitUntil:'commit'});
    const target=page.locator(hash);
    assert.ok(await focused(target),'Heading focus at '+width);
    assert.ok(await target.evaluate(el=>el.getBoundingClientRect().top>=0&&el.getBoundingClientRect().top<innerHeight));
  }finally{
    script.resolve();
    await page.close();
  }
}

async function discovery(page,visit){
  for(const hub of ['guides','examples','reference']){
    await visit('/library/'+hub+'.html');
    await page.locator('a[href$="guide-extending.html"]:visible').first().press('Enter');
    await page.waitForURL(/guide-extending.html$/);
    assert.equal(await page.locator('h1').textContent(),'Extending MiniPerf');
    assert.ok(await page.locator('article a[href*="packages-sdk-README"]').first().isVisible());
  }
  await visit('/docs.html');
  const dialog=page.locator('dialog'),find=page.locator('#find'),status=dialog.locator('[role=status]');
  const opener=page.locator('.searchOpen'),results=page.locator('#matches a');
  const pending=Promise.withResolvers();
  let requests=0;
  await page.route('**/assets/search.json',async route=>{
    if(++requests===1){
      await pending.promise;
      return route.fulfill({status:403});
    }
    if(requests===2)return route.fulfill({body:'{bad json'});
    if(requests===3)return route.abort();
    await route.fallback();
  });
  await opener.focus();
  await page.keyboard.press('Control+k');
  try{
    await find.fill('assert-text');
    assert.match(await status.textContent(),/Loading/);
    assert.equal(await status.getAttribute('aria-live'),'polite');
  }finally{pending.resolve()}
  const retry=dialog.getByRole('button',{name:'Retry'});
  for(let i=0;i<3;i++){
    await retry.waitFor();
    assert.match(await status.textContent(),/unavailable/);
    assert.ok(await focused(find));
    assert.equal(await dialog.getByRole('link').evaluate(a=>new URL(a.href).pathname),'/library/');
    await retry.press('Enter');
  }
  await results.first().waitFor();
  assert.match(await status.textContent(),/^\d+ results?/);
  assert.equal(await results.first().evaluate(a=>a.hash),'#assertText');
  await find.fill('xqz-no-such-topic');
  assert.match(await status.textContent(),/No matches.*Try/);
  assert.equal(await results.count(),0);
  await find.press('Escape');
  await page.waitForSelector('.searchOpen:focus');
  for(const [key,term,fragment] of [['/','assertText','assertText'],['Meta+k','--frozen','frozen']]){
    await page.keyboard.press(key);
    await find.fill(term);
    await results.first().waitFor();
    const first=await results.first().evaluate(a=>a.href);
    assert.equal(new URL(first).hash,'#'+fragment);
    assert.ok((await results.first().textContent()).startsWith(term));
    await find.press('ArrowDown');
    await find.press('ArrowDown');
    await find.press('ArrowUp');
    assert.equal(await find.getAttribute('aria-activedescendant'),await results.first().getAttribute('id'));
    assert.ok(await focused(find));
    await find.press('Enter');
    await page.waitForURL(first);
    await page.waitForFunction(term=>document.activeElement!==document.body&&document.activeElement.textContent.includes(term),term);
  }
  await visit('/library/guide-first-api.html');
  const next=page.locator('a[rel=next]');
  await next.press('Enter');
  await page.locator('a[rel=prev]').press('Enter');
  await page.waitForURL(/guide-first-api\.html$/);
  assert.ok(await page.locator('.crumb').getByText('Get started').isVisible());
  assert.equal(await page.locator('.version').count(),1);
  assert.match(await page.locator('.version').textContent(),/Docs build \d+\.\d+\.\d+/);
  const copy=page.locator('[data-md]'),message=page.locator('.actions [role=status]');
  const markdown=await page.locator('.actions a[href$=".md"]').evaluate(a=>a.href);
  const expected=await (await fetch(markdown)).text();
  await page.route(markdown,route=>route.fulfill({status:404}),{times:1});
  await copy.click();
  await message.filter({hasText:'Open Markdown'}).waitFor();
  await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:()=>Promise.reject(Error())}));
  await copy.click();
  await page.waitForSelector('[data-md]:enabled');
  assert.match(await message.textContent(),/Open Markdown/);
  await page.evaluate(()=>delete navigator.clipboard.writeText);
  await copy.click();
  await message.filter({hasText:'Copied'}).waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),expected);
  await page.route('**/tours/*.gif',route=>route.abort());
  await page.reload();
  const figure=page.locator('figure').filter({has:page.locator('[data-motion]')}).first();
  if(await figure.locator('.toggle').textContent()==='Play')await figure.locator('.toggle').click();
  await figure.getByText(/Recording unavailable/).waitFor();
  assert.match(await figure.locator('[data-motion]').getAttribute('src'),/\.png$/);
}

async function filters(page,visit){
  await visit('/library/examples.html');
  const items=page.locator('.listing [data-project]');
  const cards=await items.evaluateAll(nodes=>nodes.map(el=>JSON.parse(el.dataset.facets)));
  const projects=new Set(rows.filter(r=>r.project&&!r.supporting).map(r=>r.project));
  assert.equal(cards.length,projects.size);
  assert.deepEqual(new Set(cards.map(row=>row.project)),projects);
  const keys=['testType','executor','difficulty','requires','location','format'];
  const values=Object.fromEntries(keys.map(key=>[key,[...new Set(cards.flatMap(row=>row[key]))]]));
  const output=page.locator('.filter output');
  assert.equal(await output.getAttribute('aria-live'),'polite');
  const check=async selection=>{
    const expected=cards.filter(row=>Object.entries(selection).every(([key,options])=>options.some(value=>row[key].includes(value))));
    const result=await page.evaluate(selection=>{
      for(const box of document.querySelectorAll('.facets input'))box.checked=!!selection[box.name]?.includes(box.value);
      document.querySelector('.facets input').dispatchEvent(new Event('input',{bubbles:true}));
      return [...document.querySelectorAll('[data-project]')].filter(el=>el.offsetWidth).map(el=>el.dataset.project);
    },selection);
    assert.deepEqual(result,expected.map(row=>row.project),JSON.stringify(selection));
    assert.equal(await output.textContent(),result.length?result.length+(result.length===1?' project':' projects'):'No matching projects. Clear filters.');
  };
  await check({});
  for(const key of keys){
    assert.ok(values[key].length);
    const options=await page.locator('.facets input[name="'+key+'"]').evaluateAll(boxes=>boxes.map(box=>box.value));
    assert.deepEqual(options.sort(),[...values[key]].sort());
    for(const card of cards){
      const files=rows.filter(r=>r.project===card.project&&(!r.supporting||r.kind==='YAML'&&r.source===r.entrypoint));
      assert.ok(card[key].length,card.project+' lacks '+key);
      const declared=files.flatMap(r=>r[key]??[]);
      assert.deepEqual(new Set(card[key]),new Set(declared),card.project+' '+key);
    }
    for(const value of options)await check({[key]:[value]});
  }
  await check({testType:values.testType.slice(0,2)});
  for(const [left,right] of [['testType','executor'],['format','location']]){
    for(const a of values[left])for(const b of values[right])await check({[left]:[a],[right]:[b]});
  }
  const reset=page.getByRole('button',{name:'Clear filters'}),input=page.getByLabel('Search library');
  await reset.click();
  await input.fill('not-a-project');
  assert.match(await output.textContent(),/No matching projects/);
  await reset.click();
  assert.ok(await focused(input));
  assert.equal(await items.filter({visible:true}).count(),cards.length);
  const last=cards.at(-1),value=last.testType[0];
  await page.locator('.facets summary').filter({hasText:'Test type'}).click();
  const box=page.locator('input[name=testType][value="'+value+'"]');
  await box.check();
  await input.fill('examples/');
  const item=items.last();
  await item.focus();
  const before=await page.evaluate(()=>scrollY);
  const count=await output.textContent();
  const target=await item.evaluate(a=>a.href);
  await item.press('Enter');
  await page.waitForURL(target);
  await page.goBack();
  await page.waitForSelector('[data-project]:focus');
  assert.ok(await focused(item));
  assert.equal(await input.inputValue(),'examples/');
  assert.ok(await box.isChecked());
  assert.equal(await output.textContent(),count);
  assert.ok(Math.abs((await page.evaluate(()=>scrollY))-before)<2);
}

const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
try{
  for(const width of [390,850,900])for(const delayed of [false,true])await staticNavigation(browser,width,delayed);
  for(const width of [1440,390,320])for(const reduced of [false,true]){
    const page=await browser.newPage({viewport:{width,height:930},reducedMotion:reduced?'reduce':'no-preference'});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(5000);
    await page.route('**/*',local);
    const visit=async path=>{
      await page.goto(new URL(path,base).href);
      if(!['/signal/','/'].includes(path)){
        const section=sections.get(path)??({'/docs.html':'Get started','/library/examples.html':'Examples','/library/guides.html':'Guides'}[path]??'Reference');
        assert.equal(await page.locator('.top [aria-current]').textContent(),section);
        assert.match(await page.title(),/MiniPerf/i);
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+' '+path);
    };
    for(const home of ['/','/signal/']){
      await visit(home);
      for(const tag of ['header','footer']){
        const start=page.locator(tag).getByRole('link',{name:'Get started',exact:true});
        assert.ok(await start.isVisible(),home+' '+tag);
        assert.equal(await start.evaluate(a=>new URL(a.href).pathname),'/docs.html');
      }
      const lab=page.locator('header').getByRole('link',{name:'Lab',exact:true});
      assert.ok(await lab.isVisible());
      await lab.click();
      assert.equal(new URL(page.url()).hash,'#lab');
    }
    // A reader can type while the deferred script is still downloading.
    const script=Promise.withResolvers();
    await page.route('**/assets/docs.js',async route=>{
      await script.promise;
      await route.fallback();
    },{times:1});
    const search=page.getByRole('searchbox',{name:'Search library'});
    try{
      await page.getByText('Browse the developer library').click();
      await search.fill('jmeter grpc');
    }finally{script.resolve()}
    await page.waitForLoadState('domcontentloaded');
    const checkResults=async source=>{
      const rows=page.locator('.listing [data-source]');
      const visible=await rows.filter({visible:true}).evaluateAll(nodes=>nodes.map(node=>node.dataset.source));
      if(source){
        assert.ok(visible.length<await rows.count(),'Search should narrow the listing');
        assert.equal(visible.filter(value=>value===source).length,1,'Expected one result for '+source);
      }else assert.deepEqual(visible,[]);
      const total=visible.length;
      assert.equal(await page.locator('.filter output').textContent(),total?total+(total===1?' entry':' entries'):'No matches');
    };
    await checkResults('docs/jmeter-grpc.md');
    await search.fill('zzzz-no-match');
    await checkResults();
    await search.fill('SDK extension');
    await checkResults('packages/sdk/README.md');
    await page.locator('[data-source="packages/sdk/README.md"]').click();
    assert.match(page.url(),/packages-sdk-README.html$/);
    for(const path of ['/docs.html','/library/guide-monitoring.html','/library/guide-local-agents.html','/library/examples-journey-checkout-yaml.html']){
      await visit(path);
      if(process.env.CAPTURE_DIR)await page.screenshot({path:process.env.CAPTURE_DIR+'/'+width+'-'+(reduced?'reduced-':'')+path.split('/').pop()+'.png'});
    }
    assert.ok(await page.locator('article').evaluate(el=>{
      let before=el.querySelector('figure').previousElementSibling;
      if(before.tagName==='P'&&before.textContent.includes('original project layout'))before=before.previousElementSibling;
      return before.matches('div.code');
    }));
    const yaml=page.locator('pre[data-language="yaml"]').first();
    const colors=await yaml.locator('span').evaluateAll(nodes=>new Set(nodes.map(el=>getComputedStyle(el).color)).size);
    assert.ok(colors>=4,'YAML needs distinct colors for keys, values, symbols and comments');
    const original=await page.evaluate(async()=>await (await fetch(location.pathname.replace('.html','.txt'))).text());
    assert.equal(await yaml.textContent(),original);
    await page.context().grantPermissions(['clipboard-write','clipboard-read']);
    await yaml.locator('..').getByRole('button',{name:'Copy',exact:true}).click();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),original);
    const tour=page.locator('figure img');
    assert.ok(await tour.evaluate(img=>img.naturalWidth>0));
    assert.equal((await tour.getAttribute('src')).endsWith('.gif'),!reduced);
    await page.locator('.toggle').click();
    assert.equal((await tour.getAttribute('src')).endsWith('.gif'),reduced);
    await page.locator('.searchOpen').click();
    await page.getByLabel('Search all docs').fill('journey internals');
    await page.locator('dialog').getByText('How a native journey runs').click();
    assert.match(page.url(),/docs-journey-internals.html$/);
    if(width<=850)await page.locator('.navToggle').click();
    await page.locator('.destinations:visible').getByText('Guides',{exact:true}).click();
    if(width<=850)await page.locator('.navToggle').click();
    await page.locator('#topics summary').filter({hasText:'Monitoring'}).click();
    await page.locator('#topics').getByText('Monitor a slowdown',{exact:true}).click();
    assert.match(page.url(),/guide-monitoring.html$/);
    for(const [file,lang] of [['guide-start','bash'],['docs-monitoring-graphite','yaml'],['examples-load-lab-k6-js','js']]){
      await visit('/library/'+file+'.html');
      assert.ok(await page.locator('pre[data-language="'+lang+'"] .syn-'+(lang==='yaml'?'name':'keyword')).count());
      assert.equal(await page.locator('.code figure').count(),0);
    }
    await visit('/library/reference.html');
    const openReference=async()=>{
      if(width<=850)await page.locator('.navToggle').click();
      assert.ok(await menu.isVisible());
    };
    const menu=page.locator('#rail nav[aria-label="Reference"]');
    await openReference();
    const links=await menu.locator('a').evaluateAll(nodes=>nodes.map(a=>a.href));
    const entries=await page.locator('[data-source]').evaluateAll(nodes=>nodes.map(a=>a.href));
    assert.ok(entries.length>0&&entries.every(href=>links.includes(href)));
    assert.equal(new Set(links).size,links.length);
    await menu.locator('summary').filter({hasText:'Executor directory'}).click();
    await menu.locator('a[href$="ref-executor-external-results-loader.html"]').click();
    await page.waitForURL(/ref-executor-external-results-loader.html$/);
    await openReference();
    const current=menu.locator('details[open] [aria-current="page"]');
    assert.equal(await current.count(),1);
    assert.ok(await current.evaluate(link=>{
      const rect=link.getBoundingClientRect(),rail=document.querySelector('#rail');
      return rect.top>=rail.getBoundingClientRect().top&&rect.bottom<=innerHeight&&rail.scrollWidth<=rail.clientWidth;
    }));
    await visit('/library/reference.html');
    await search.fill('--authorize-load');
    await checkResults('reference/cli-cloud');
    await visit('/library/executors.html');
    assert.equal(await page.locator('[data-source^="reference/executor-"]').count(),rows.filter(r=>!r.parent&&r.kind==='Executor').length);
    await visit('/library/ref-cli-ai-discover.html');
    await page.locator('.transcript summary').click();
    assert.match(await page.locator('.transcript pre').first().textContent(),/miniperf ai discover --json/);
    const agents=await page.locator('.transcript pre').last().textContent();
    assert.ok(agents.trim()&&!/usage:|--help/i.test(agents));
    assert.match(await page.locator('figure img').getAttribute('data-motion'),/cmd-ai-discover$/);
    await visit('/library/ref-executor-k6.html');
    assert.match(await page.locator('.transcript pre').last().textContent(),/transactions.*known failures/);
    await visit('/library/ref-cli-plan-compile-run.html');
    await visit('/library/docs-terminal.html');
    const clips=page.locator('figure img[data-motion]');
    assert.equal(await clips.count(),2);
    for(let i=0;i<2;i++){
      const clip=clips.nth(i);
      await clip.evaluate(img=>img.decode());
      const autoplay=!reduced&&i===0;
      assert.equal((await clip.getAttribute('src')).endsWith('.gif'),autoplay);
      await page.locator('.toggle').nth(i).click();
      await clip.evaluate(img=>img.decode());
      assert.equal((await clip.getAttribute('src')).endsWith('.gif'),!autoplay);
      assert.ok(await page.locator('figure img[src$=".gif"]').count()<=1);
    }
    const stills=page.locator('article a > img');
    assert.equal(await stills.count(),2);
    assert.ok(await stills.evaluateAll(images=>images.every(img=>img.naturalWidth===1010 && img.src===img.parentElement.href)));
    await page.goto(new URL('/docs.html?theme=signal#checkout',base).href);
    await page.waitForURL(/guide-checkout.html$/);
    if(!reduced&&width===1440){
      await filters(page,visit);
      await discovery(page,visit);
    }
    await page.goto(new URL('/docs.html#start',base).href);
    await page.waitForURL(/guide-start.html$/);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Library verified at '+width+'px, reduced motion '+reduced);
  }
}finally{await browser.close()}
