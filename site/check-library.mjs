// Run against a local build served with a static HTTP server.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';

const base=process.argv[2];
const rows=await (await fetch(new URL('/assets/search.json',base))).json();
const destinations=['Get started','Guides','Concepts','Reference','Examples','Extend'];
const sections=new Map(rows.map(row=>['/'+row.href,row.destination]));
const local=route=>new URL(route.request().url()).origin===new URL(base).origin?route.continue():route.abort();
const focused=locator=>locator.evaluate(el=>el===document.activeElement);

async function openMenu(page){
  const toggle=page.locator('.navToggle');
  if(await toggle.isVisible())await toggle.press('Enter');
  await page.locator('#topics').waitFor();
}

// Supporting files used to expand their own topic, leaving the parent project hidden.
// Check the current link both in the static HTML and with scripts running.
async function locations(page){
  for(const path of ['/library/','/library/topic-cloud.html']){
    await page.goto(new URL(path,base).href);
    await openMenu(page);
    assert.equal(await page.locator('.destinations [aria-current]').count(),0);
    assert.equal(await page.locator('#topics [aria-current=page]').evaluate(a=>a.pathname),path);
  }
  // The examples index has a topic but no parent project. Expand the breadcrumb
  // topic without marking any of its projects as the current article.
  await page.goto(new URL('/library/examples-README.html',base).href);
  await openMenu(page);
  const topic=await page.locator('.crumb a[href$="topic-data.html"]').textContent();
  assert.ok(await page.locator('#topics details[open] summary').filter({hasText:topic}).isVisible());
  assert.equal(await page.locator('#topics nav [aria-current]').count(),0);
  await page.goto(new URL('/library/examples-journey-browse-yaml.html',base).href);
  await openMenu(page);
  const parent=page.locator('#topics details[open] [aria-current=location]');
  assert.ok(await parent.isVisible());
  assert.equal(await parent.evaluate(a=>a.pathname),'/library/examples-journey-README.html');
}

// A late Copy button used to move Download source under the pointer.
async function delayedDownload(page){
  const script=Promise.withResolvers();
  await page.route('**/assets/docs.js',async route=>{
    await script.promise;
    await route.fallback();
  },{times:1});
  let x,y;
  try{
    await page.goto(new URL('/library/examples-journey-checkout-yaml.html',base).href,{waitUntil:'commit'});
    await page.waitForFunction(()=>document.querySelector('link[href$="docs.css"]')?.sheet!=null);
    const link=page.locator('.actions a[download]');
    await link.scrollIntoViewIfNeeded();
    const box=await link.boundingBox();
    x=box.x+box.width/2;
    y=box.y+box.height/2;
    await page.mouse.move(x,y);
  }finally{script.resolve()}
  await page.locator('[data-md]').waitFor();
  assert.ok(await page.evaluate(([x,y])=>!!document.elementFromPoint(x,y)?.closest('.actions a[download]'),[x,y]),
    'Download source moved when Copy for agent appeared');
}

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
    if(!delayed)await locations(page);
    await page.goto(new URL('/library/guide-first-api.html',base).href,{waitUntil:delayed?'commit':'load'});
    if(delayed)await page.waitForFunction(()=>document.querySelector('link[href$="docs.css"]')?.sheet!=null);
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
    // Narrow screens keep the Extend tab in the collapsed menu.
    await openMenu(page);
    await page.locator('a[href$="guide-extending.html"]:visible').first().press('Enter');
    await page.waitForURL(/guide-extending.html$/);
    assert.equal(await page.locator('h1').textContent(),'Extend MiniPerf');
    assert.ok(await page.locator('article a[href*="packages-sdk-README"]').first().isVisible());
  }
  // A 70ch article cap used to squeeze tables, code and recordings even on large displays.
  const main=await page.locator('main').boundingBox();
  const article=await page.locator('article').boundingBox();
  assert.equal(article.width,main.width);
  if(page.viewportSize().width===1440)assert.ok(article.width>=825);
  assert.ok(await page.locator('article pre, article figure, article .table-wrap').evaluateAll(nodes=>
    nodes.every(el=>el.offsetWidth<=el.closest('article').clientWidth)));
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
  for(const [key,term,fragment] of [
    ['/','assertText','assertText'],['/','assert-text','assertText'],['Meta+k','--frozen','frozen'],
    ['/','AI flow control','ai-flow-control'],['/','--strict-replay','strict-replay'],['/','--export','cmd-runtime-serve-export']
  ]){
    await page.keyboard.press(key);
    await find.fill(term);
    await results.first().waitFor();
    const first=await results.first().evaluate(a=>a.href);
    assert.equal(new URL(first).hash,'#'+fragment);
    const label=term==='assert-text'?fragment:term;
    assert.ok((await results.first().textContent()).startsWith(label));
    await find.press('ArrowDown');
    await find.press('ArrowDown');
    await find.press('ArrowUp');
    assert.equal(await find.getAttribute('aria-activedescendant'),await results.first().getAttribute('id'));
    assert.ok(await focused(find));
    await find.press('Enter');
    await page.waitForURL(first);
    // Re-selecting the current URL used to return focus to the body after the dialog closed.
    await page.waitForFunction(label=>document.activeElement.closest('main')&&document.activeElement.textContent.includes(label),label);
  }
  await visit('/library/examples-ai-flow-control-branch-yaml.html');
  const transcript=page.locator('figure .transcript');
  await transcript.locator('summary').click();
  assert.equal(await transcript.locator('pre[data-language="bash"]').evaluate(el=>getComputedStyle(el).whiteSpace),'pre-wrap');
  assert.ok(await transcript.locator('pre[data-language="text"]').evaluate(el=>
    getComputedStyle(el).whiteSpace==='pre' && getComputedStyle(el).overflowX==='auto'
      && el.clientWidth<=el.closest('article').clientWidth));
  await visit('/library/guide-first-api.html');
  const next=page.locator('a[rel=next]');
  await next.press('Enter');
  await page.locator('a[rel=prev]').press('Enter');
  await page.waitForURL(/guide-first-api\.html$/);
  assert.ok(await page.locator('.crumb').getByText('Get started').isVisible());
  assert.equal(await page.locator('.version').count(),1);
  assert.match(await page.locator('.version').textContent(),/Docs build \d+\.\d+\.\d+/);
  // Choosing the current article used to leave its heading offscreen.
  await page.keyboard.press('End');
  await page.waitForFunction(()=>scrollY>0&&scrollY+innerHeight>=document.documentElement.scrollHeight-1);
  assert.ok(await page.locator('h1').evaluate(h=>h.getBoundingClientRect().bottom<0));
  await page.keyboard.press('Control+k');
  await find.fill('Run your first API test');
  await results.first().waitFor();
  assert.equal(await results.first().evaluate(a=>a.href),page.url());
  await find.press('Enter');
  await page.waitForSelector('#content:focus');
  assert.ok(await page.locator('h1').evaluate(h=>{
    const rect=h.getBoundingClientRect();
    return rect.top>=0&&rect.bottom<=innerHeight;
  }));
  const copy=page.locator('[data-md]'),message=page.locator('.actions [role=status]');
  const markdown=await page.locator('.actions a[href$=".md"]').evaluate(a=>a.href);
  const expected=await (await fetch(markdown)).text();
  // The disabled button used to drop keyboard focus. A 200 access page could also
  // overwrite the clipboard. Hold each response until we observe the pending state.
  await page.evaluate(()=>navigator.clipboard.writeText('unchanged'));
  for(const response of [
    {status:404},{status:403},{contentType:'text/html',body:'Access denied'},
    {contentType:'text/plain',body:'<!doctype html><title>Login</title>'},
    {contentType:'text/plain',body:'Access denied'},
    {contentType:'text/markdown',body:expected+'\nUnrelated text'},null
  ]){
    const pending=Promise.withResolvers();
    await page.route(markdown,async route=>{
      await pending.promise;
      return response?route.fulfill(response):route.fallback();
    },{times:1});
    try{
      await copy.press('Enter');
      await message.filter({hasText:'Copying'}).waitFor();
      assert.ok(await focused(copy));
    }finally{pending.resolve()}
    await message.filter({hasText:response?'Open Markdown':'Copied'}).waitFor();
    assert.ok(await focused(copy));
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),response?'unchanged':expected);
  }
  await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:()=>Promise.reject(Error())}));
  await copy.press('Enter');
  await message.filter({hasText:'Open Markdown'}).waitFor();
  assert.ok(await focused(copy));
  await page.evaluate(()=>delete navigator.clipboard.writeText);
  await copy.click();
  await message.filter({hasText:'Copied'}).waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),expected);
  // A slow article copy used to overwrite a newer code copy. Hold the request
  // until the code is copied, then verify the cancellation and clipboard.
  const held=Promise.withResolvers();
  await page.route(markdown,async route=>{
    await held.promise;
    await route.fallback();
  },{times:1});
  const code=page.locator('article .code').first();
  const snippet=await code.locator('code').textContent();
  const [request]=await Promise.all([page.waitForRequest(markdown),copy.press('Enter')]);
  try{
    await Promise.all([
      page.waitForEvent('requestfailed',event=>event===request),
      code.locator('[data-copy]').click()
    ]);
    await page.getByText('Copied to clipboard',{exact:true}).waitFor();
  }finally{held.resolve()}
  assert.equal(await message.textContent(),'');
  assert.equal(await copy.getAttribute('aria-disabled'),null);
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),snippet);
  await page.route('**/tours/*.gif',route=>route.abort());
  await page.reload();
  const figure=page.locator('figure').filter({has:page.locator('[data-motion]')}).first();
  if(await figure.locator('.toggle').textContent()==='Play')await figure.locator('.toggle').click();
  await figure.getByText(/Recording unavailable/).waitFor();
  assert.match(await figure.locator('[data-motion]').getAttribute('src'),/\.png$/);
}

// When both source elements failed the video itself never emitted an error.
async function unavailableVideo(page,visit){
  await page.route('**/tours/hero.{mp4,webm}',route=>route.abort());
  for(const path of ['/','/docs.html']){
    await visit(path);
    const caption=page.locator('figure:has(video) figcaption');
    await caption.filter({hasText:'Video unavailable'}).waitFor();
    for(const extension of ['gif','png'])assert.ok(await caption.locator('a[href$="hero.'+extension+'"]').isVisible());
    // Bare caption and header links used to have line-height-sized hit areas.
    if(path==='/docs.html'){
      const small=await page.locator('.top a:visible,article figure figcaption a').evaluateAll(nodes=>nodes.filter(a=>{
        const {width,height}=a.getBoundingClientRect();
        return width<24||height<24;
      }).map(a=>a.textContent));
      assert.deepEqual(small,[]);
    }
  }
}

async function labCommands(page){
  await page.goto(new URL('/signal/playground.html',base).href);
  // Copied replay commands must disclose provider costs and transfers before a live run.
  for(const name of ['load','checkout','browse','sign-in']){
    await page.locator('[data-test="'+name+'"]').click();
    await page.locator('[data-view=replay]').click();
    await page.locator('#copy').click();
    await page.locator('#copy span').filter({hasText:'Copied'}).waitFor();
    // On small screens the visually hidden "Copied" status used to widen the page.
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),
      'Horizontal overflow after copying '+name+' at '+page.viewportSize().width+'px');
    const copied=await page.evaluate(()=>navigator.clipboard.readText());
    assert.match(copied,/miniperf compile/);
    const before=copied.split('miniperf compile')[0];
    assert.match(before,/provider/i);
    assert.match(before,/charges|cost/i);
    assert.match(before,/send/i);
    assert.match(before,/lock/i);
    if(name==='load'){
      assert.match(before,/100 users/);
      assert.match(before,/30 decisions/);
      assert.match(before,/POST/);
      assert.match(before,/miniperf plan .*shop\.yaml --explain/);
      assert.doesNotMatch(copied,/^miniperf (compile|run)/m);
      // The final step showed a success checkmark alongside the AI limit warning.
      const last=page.locator('.step').last();
      await last.click();
      assert.match(await page.locator('.state').textContent(),/Over AI limit/);
      assert.equal(await last.locator('span').textContent(),'!');
      assert.ok(!await last.evaluate(el=>el.classList.contains('done')));
    }
    if(name==='sign-in'){
      // Running from the ZIP root used to store both secrets without a project scope.
      assert.deepEqual(before.split('\n').filter(line=>line.includes('secret set')),[
        'miniperf secret set SHOPPER_EMAIL --for examples/api/journey/sign-in.yaml',
        'miniperf secret set SHOPPER_PASSWORD --for examples/api/journey/sign-in.yaml'
      ]);
    }
  }
}

// Grouped results used to drop filenames and aliases along with supporting files.
// A shared filename must find each project once, never a separate row for each file.
async function fileSearch(page,input,items){
  const cases=[
    ['browse.yaml','examples/api/journey'],
    ['examples/journey/browse.yaml','examples/api/journey'],
    ['examples/api/journey/browse.yaml','examples/api/journey'],
    ['checkout-ramp.yaml','examples/starter/hero'],
    ['jmeter.yaml','examples/engines/load-lab'],
    ['books.yaml','examples/api/first-run','examples/integrations/monitoring']
  ];
  for(const [term,...projects] of cases){
    await input.fill(term);
    const visible=await items.filter({visible:true}).evaluateAll(nodes=>nodes.map(a=>a.dataset.project));
    assert.deepEqual(visible.sort(),projects.sort(),term);
  }
  await input.fill('');
  await page.locator('.searchOpen').press('Enter');
  const find=page.locator('#find');
  const matches=page.locator('#matches [aria-label=Project] a');
  for(const [term,...projects] of cases){
    await find.fill(term);
    await matches.first().waitFor();
    const expected=projects.map(project=>'/'+rows.find(row=>row.project===project&&!row.supporting).href);
    assert.deepEqual((await matches.evaluateAll(nodes=>nodes.map(a=>a.pathname))).sort(),expected.sort(),term);
    if(term==='jmeter.yaml'){
      // The README's format used to hide the runnable format in the result.
      const hint=await matches.locator('small').textContent();
      assert.match(hint,/Workload YAML/);
      assert.doesNotMatch(hint,/Reference/);
    }
  }
  await find.press('Escape');
  await page.waitForSelector('.searchOpen:focus');
}

// An edit made before docs.js arrived used to discard unrelated URL filters.
// Check both directions using the same final selection and project list.
async function delayedFilters(page){
  const input=page.getByLabel('Search library');
  const box=page.locator('input[name=executor][value=jmeter]');
  for(const initial of ['executor=jmeter','query=examples']){
    const script=Promise.withResolvers();
    await page.route('**/assets/docs.js',async route=>{
      await script.promise;
      await route.fallback();
    },{times:1});
    try{
      await page.goto(new URL('/library/examples.html?'+initial,base).href,{waitUntil:'commit'});
      if(initial.startsWith('executor'))await input.fill('examples');
      else{
        await page.locator('.facets summary').filter({hasText:'Executor'}).click();
        await box.check();
      }
    }finally{script.resolve()}
    await page.waitForLoadState('load');
    assert.equal(await input.inputValue(),'examples');
    assert.ok(await box.isChecked());
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{query:'examples',executor:'jmeter'});
    const items=page.locator('.listing [data-project]');
    const expected=await items.evaluateAll(nodes=>nodes.filter(el=>JSON.parse(el.dataset.facets).executor.includes('jmeter')).map(el=>el.dataset.project));
    assert.ok(expected.length>0&&expected.length<await items.count());
    assert.deepEqual(await items.filter({visible:true}).evaluateAll(nodes=>nodes.map(el=>el.dataset.project)),expected);
  }
}

async function filterKeyboard(page,input,output){
  // When opened at the bottom, closing search used to focus an offscreen button.
  await page.keyboard.press('End');
  await page.waitForFunction(()=>scrollY>0&&scrollY+innerHeight>=document.documentElement.scrollHeight-1);
  await page.keyboard.press('Control+k');
  await page.locator('#find').press('Escape');
  await page.waitForFunction(()=>{
    const button=document.querySelector('.searchOpen'),rect=button.getBoundingClientRect();
    return button===document.activeElement&&rect.top>=0&&rect.bottom<=innerHeight;
  });
  const toggle=page.locator('.navToggle');
  if(await toggle.isVisible()){
    // Escape in a searchbox used to close the menu and strand a stale count.
    await openMenu(page);
    const total=await output.textContent();
    await input.fill('not-a-project');
    assert.match(await output.textContent(),/No matching/);
    await input.press('Escape');
    assert.equal(await input.inputValue(),'');
    assert.ok(await focused(input));
    assert.equal(await output.textContent(),total);
    assert.ok(await page.locator('#topics').isVisible());
    await toggle.press('Escape');
    assert.ok(await focused(toggle));
    assert.ok(await page.locator('#topics').isHidden());
  }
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
  const reset=page.getByRole('button',{name:'Clear filters'}),input=page.getByLabel('Search library');
  await filterKeyboard(page,input,output);
  // Long mobile labels used to break in the middle of a word.
  assert.deepEqual(await items.locator('b').evaluateAll(labels=>labels.flatMap(label=>{
    const range=document.createRange(),broken=[];
    for(const word of label.textContent.matchAll(/\w+/g)){
      range.setStart(label.firstChild,word.index);
      range.setEnd(label.firstChild,word.index+word[0].length);
      if(range.getClientRects().length>1)broken.push(word[0]);
    }
    return broken;
  })),[]);
  await fileSearch(page,input,items);
  // An outline jump keeps the same document. Back and Forward must reapply
  // the filters even though the page is not loaded again.
  if(await page.locator('.outline').isVisible()){
    await input.fill('api');
    await page.locator('.outline nav a:visible').first().click();
    await input.fill('browser');
    await page.goBack();
    assert.equal(await input.inputValue(),'api');
    await page.goForward();
    assert.equal(await input.inputValue(),'browser');
    await reset.click();
  }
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
      // A Markdown README is not a runnable project format.
      const declared=files.flatMap(r=>r[key]??[]).filter(value=>key!=='format'||value!=='Reference');
      assert.deepEqual(new Set(card[key]),new Set(declared),card.project+' '+key);
    }
    for(const value of options)await check({[key]:[value]});
  }
  await check({testType:values.testType.slice(0,2)});
  for(const [left,right] of [['testType','executor'],['format','location']]){
    for(const a of values[left])for(const b of values[right])await check({[left]:[a],[right]:[b]});
  }
  assert.ok(!values.format.includes('Reference'));
  // Start URL checks in a new document after the synthetic facet combinations.
  await visit('/library/examples.html');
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
  const extra=page.locator('input[name=testType][value="'+values.testType.find(type=>type!==value)+'"]');
  await extra.check();
  const selected=new Set([value,await extra.inputValue()]);
  const shared=new URL(page.url());
  assert.equal(shared.searchParams.get('query'),'examples/');
  assert.deepEqual(new Set(shared.searchParams.getAll('testType')),selected);
  const filtered=await output.textContent();
  // Check a fresh visit, without the previous history.state or form restoration.
  await visit('/library/examples.html');
  await page.goto(shared.href);
  assert.equal(await input.inputValue(),'examples/');
  assert.equal(await output.textContent(),filtered);
  assert.deepEqual(new Set(await page.locator('input[name=testType]:checked').evaluateAll(nodes=>nodes.map(el=>el.value))),selected);
  await page.locator('.facets summary').filter({hasText:'Test type'}).click();
  await extra.uncheck();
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
  // A second trip via global search used to restore the previous project's
  // stale query, facets and focus even after the reader changed their filters.
  await box.uncheck();
  await input.fill('browser');
  const updated=await output.textContent();
  await page.locator('.searchOpen').press('Enter');
  await page.locator('#find').fill('assert-text');
  await page.locator('#matches a[href$="#assertText"]').first().waitFor();
  await page.locator('#find').press('Enter');
  await page.waitForURL(/#assertText$/);
  await page.goBack();
  assert.equal(await input.inputValue(),'browser');
  assert.equal(await output.textContent(),updated);
  assert.ok(!await box.isChecked());
  assert.ok(!await focused(item));
  await reset.click();
  assert.equal(new URL(page.url()).search,'');
}

// A copied npm or npx command for MiniPerf is one event. Every copy below uses the real clipboard.
async function copyEvents(page){
  page.setDefaultTimeout(5000);
  for(const origin of ['https://miniperf.io','https://review.invalid'])
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const open=async url=>{
    await page.goto(url);
    await page.evaluate(()=>navigator.clipboard.writeText('unchanged'));
  };
  const clipboard=()=>page.evaluate(()=>navigator.clipboard.readText());
  // Everything after the entry that the loader adds.
  const events=()=>page.evaluate(()=>window.dataLayer.slice(1).map(entry=>Array.from(entry)));
  const event=(command_type,copy_method)=>['event','miniperf_command_copy',{command_type,copy_method}];
  const sent=async expected=>{
    await page.waitForFunction(()=>window.dataLayer.length>1);
    assert.deepEqual(await events(),[expected]);
  };
  // The button reports from a timer, so give it one turn before looking.
  const silent=async()=>{
    await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve)));
    assert.deepEqual(await events(),[]);
  };
  const copied=()=>page.getByText('Copied to clipboard',{exact:true}).waitFor();
  const install=page.locator('button.install');
  const block=page.locator('.code code').first(),button=page.locator('.code button').first();

  await open('https://miniperf.io/');
  await install.click();
  await copied();
  assert.equal(await clipboard(),await install.getAttribute('data-copy'));
  await sent(event('npx','button'));

  await open('https://miniperf.io/library/guide-start.html');
  await button.click();
  await copied();
  assert.match(await clipboard(),/^npm install -g @maxoperf\/miniperf\n/);
  await sent(event('npm','button'));

  await open('https://miniperf.io/library/guide-start.html');
  await block.click({clickCount:3,position:{x:5,y:5}});
  await page.keyboard.press('Control+C');
  assert.equal((await clipboard()).trim(),'npm install -g @maxoperf/miniperf');
  await sent(event('npm','manual'));

  await open('https://miniperf.io/docs.html');
  const other=await block.textContent();
  await button.click();
  await copied();
  assert.equal(await clipboard(),other);
  await silent();
  await page.evaluate(()=>navigator.clipboard.writeText('unchanged'));
  await block.selectText();
  await page.keyboard.press('Control+C');
  assert.equal((await clipboard()).trim(),other.trim());
  await silent();

  for(const [text,type] of [
    ['npx @maxoperf/miniperf run shop.yaml','npx'],
    ['npm install -g @maxoperf/miniperf@0.1.76','npm'],
    ['npm ci && npx @maxoperf/miniperf ci','npx'],
    ['npx miniperf --version'],
    ['npm install @maxoperf/miniperf-sdk'],
    ['npm install -g @maxoperf/cli'],
    ['miniperf run shop.yaml'],
    ['For a local npm installation you can point the comment directly at ./node_modules/@maxoperf/miniperf/schemas/'],
    ['miniperf --version\nnpx --yes @maxoperf/miniperf ci','npx'],
  ]){
    await open('https://miniperf.io/library/guide-start.html');
    await page.evaluate(text=>window.trackCopy(text,'button'),text);
    assert.deepEqual(await events(),type?[event(type,'button')]:[],text);
  }

  await open('https://miniperf.io/library/guide-installation.html');
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+C');
  const all=await clipboard();
  assert.ok(all.length>500&&all.includes('npx @maxoperf/miniperf'));
  await silent();
  await page.locator('[data-md]').click();
  await page.getByRole('status').filter({hasText:/^Copied$/}).waitFor();
  assert.match(await clipboard(),/npx @maxoperf\/miniperf/);
  await silent();

  await open('https://miniperf.io/library/guide-start.html');
  await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:()=>Promise.reject(Error())}));
  const prompt=page.waitForEvent('dialog');
  await Promise.all([prompt.then(dialog=>dialog.dismiss()),button.click()]);
  await silent();

  await open('https://miniperf.io/library/guide-start.html');
  let dialogs=0;
  const dismiss=dialog=>{dialogs++;return dialog.dismiss()};
  page.on('dialog',dismiss);
  await page.evaluate(()=>{window.trackCopy=()=>{throw Error('tracking failed')}});
  await button.click();
  await copied();
  await silent();
  assert.equal(dialogs,0);
  page.off('dialog',dismiss);
  assert.deepEqual(errors.splice(0),['tracking failed']);

  await open('https://review.invalid/');
  await install.click();
  await copied();
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve)));
  assert.equal(await clipboard(),await install.getAttribute('data-copy'));
  assert.equal(await page.evaluate(()=>window.dataLayer),undefined);
  assert.deepEqual(errors,[]);
}

// Exercise production URLs with the local build and a stub container. No real analytics traffic.
async function tagManager(browser){
  const page=await browser.newPage({reducedMotion:'reduce'});
  const src='https://www.googletagmanager.com/gtm.js?id=GTM-WLGCCJ62';
  const tags=[];
  const paths=['/','/releases/','/docs.html','/library/guide-extending.html','/signal/','/signal/playground.html'];
  // Read only the documents and the real loader before navigating. Routing
  // unrelated images or video via page.request races page teardown.
  const fixtures=new Map();
  const copyFiles=['/assets/common.js','/assets/docs.js','/library/guide-start.html',
    '/library/guide-installation.html','/library/guide-installation.md'];
  for(const path of [...paths,'/assets/tag-manager.js',...copyFiles]){
    const response=await fetch(new URL(path,base));
    assert.equal(response.status,200,path);
    fixtures.set(path,{contentType:response.headers.get('content-type'),body:await response.text()});
  }
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.hostname==='www.googletagmanager.com'){
      tags.push(url.href);
      return route.fulfill({contentType:'text/javascript',body:'window.tagTest = true;'});
    }
    const fixture=fixtures.get(url.pathname);
    if(!fixture||!['miniperf.io','www.miniperf.io','review.invalid'].includes(url.hostname))return route.abort();
    return route.fulfill(fixture);
  });
  for(const path of paths){
    tags.length=0;
    await page.goto('https://miniperf.io'+path);
    await page.waitForFunction(()=>window.tagTest,null,{timeout:5000});
    assert.deepEqual(tags,[src],path);
    assert.ok(await page.evaluate(()=>window.dataLayer.length===1 && window.dataLayer[0][0]==='js'
      && window.dataLayer[0][1] instanceof Date && typeof window.gtag==='function'));
    assert.equal(await page.locator('script[src="'+src+'"]').count(),1);
    if(path==='/')assert.equal(await page.frameLocator('#playground').locator('html').evaluate(()=>window.dataLayer),undefined);
  }
  tags.length=0;
  await page.goto('https://review.invalid/docs.html');
  assert.deepEqual(tags,[]);
  assert.equal(await page.evaluate(()=>window.dataLayer),undefined);
  await copyEvents(page);
  await page.unrouteAll({behavior:'wait'});
  await page.close();
}

// A bookmark to a merged page, a moved section or an old group of a hub opens the new home.
async function forwards(browser){
  for(const javaScriptEnabled of [true,false]){
    const page=await browser.newPage({javaScriptEnabled});
    page.setDefaultTimeout(5000);
    await page.route('**/*',local);
    const moved=[['guide-install.html','guide-installation.html'],['docs-converters.html','ref-utilities.html#what-each-converter-reads'],
      ['integrations.html','guides.html'],['guide-resize.html','guide-performance.html#resize-without-restarting']];
    if(javaScriptEnabled)moved.push(['docs-converters.html#jmx-elements','ref-utilities.html#jmx-elements'],
      ['integrations.html#section-3','topic-agents.html'],['reference.html#section-7','topic-engines.html'],
      ['docs-executors.html#mqtt-with-jmeter','docs-jmeter-protocols.html#mqtt-with-jmeter'],
      ['guide-correlation.html#reuse-form-and-plain-text-response-fields','guide-correlation-cases.html#reuse-form-and-plain-text-response-fields']);
    for(const [from,to] of moved){
      await page.goto('about:blank');
      await page.goto(new URL('/library/'+from,base).href,{waitUntil:'commit'});
      await page.waitForURL(new URL('/library/'+to,base).href);
      if(to.includes('#'))assert.ok(await page.locator('#'+to.split('#')[1]).isVisible(),to);
    }
    await page.close();
  }
}

// The headline types each kind of test in turn. Its full text stays available to everyone else.
async function headline(page,reduced,cycle){
  const h1=page.locator('h1'),typed=h1.locator('.typed'),motion=page.locator('.motion');
  assert.equal(await h1.locator('.full').textContent(),'AI intent-driven API, browser and load tests.');
  assert.equal(await h1.locator('.full').getAttribute('aria-hidden'),null);
  assert.equal(await typed.getAttribute('aria-hidden'),'true');
  assert.equal(await typed.isVisible(),!reduced);
  assert.equal(await motion.isVisible(),!reduced);
  if(reduced||!cycle)return;
  assert.ok((await h1.locator('.full').boundingBox()).width<=1,'Only the typed sentence shows');
  const seen=await page.evaluate(async()=>{
    const h1=document.querySelector('h1'),kind=h1.querySelector('.kind'),caret=h1.querySelector('.caret'),words=new Set(),heights=new Set(),widths=[],gaps=[];
    const letters=document.createRange(),end=performance.now()+15000;
    while(words.size<3&&performance.now()<end){
      if(caret.matches('.blink'))words.add(kind.textContent);
      heights.add(Math.round(h1.getBoundingClientRect().height));
      widths.push(document.documentElement.scrollWidth-innerWidth);
      letters.selectNodeContents(kind);
      gaps.push(caret.getBoundingClientRect().left-letters.getBoundingClientRect().right);
      await new Promise(requestAnimationFrame);
    }
    return {words:[...words].sort(),heights:heights.size,overflow:Math.max(...widths),clear:Math.min(...gaps)>0};
  });
  assert.deepEqual(seen,{words:['API','browser','load'],heights:1,overflow:0,clear:true});
  // Act in the page, on the frame that shows part of a word.
  const partial=action=>page.evaluate(async action=>{
    const kind=document.querySelector('.kind');
    while(!['b','br','bro','brow'].includes(kind.textContent))await new Promise(requestAnimationFrame);
    if(action==='pause')document.querySelector('.motion').click();
  },action);
  await partial('pause');
  assert.equal(await motion.getAttribute('aria-label'),'Play headline animation');
  // Longer than the rest of the word, one pause between words and the next word.
  await page.waitForTimeout(3500);
  assert.match(await page.locator('.kind').textContent(),/^(API|browser|load)$/,'A paused headline ends on a whole word');
  const word=await page.locator('.kind').textContent();
  assert.equal(await page.locator('.caret.blink').count(),0);
  await page.waitForTimeout(2500);
  assert.equal(await page.locator('.kind').textContent(),word);
  await motion.click();
  await page.waitForFunction(old=>document.querySelector('.kind').textContent!==old,word);
  await partial();
  await page.emulateMedia({reducedMotion:'reduce'});
  await typed.waitFor({state:'hidden'});
  assert.ok(await motion.isHidden());
  assert.ok((await h1.locator('.full').boundingBox()).width>1);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await typed.waitFor();
}

async function verify(browser,reduced){
  for(const width of [1440,390,320,360,400]){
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
    await page.goto(new URL('/releases/',base).href);
    const latest=await page.locator('.versions a').first().getAttribute('href');
    assert.match(latest,/^#v[0-9]+[.][0-9]+[.][0-9]+$/);
    const release=page.locator('article').first();
    assert.equal(await release.getAttribute('id'),latest.slice(1));
    assert.equal(await release.getByText('GitHub release ↗').getAttribute('href'),'https://github.com/MaxoPerf/miniperf/releases/tag/'+latest.slice(1));
    await release.locator('summary').click();
    assert.equal(await release.locator('details[open] code').innerText(),'npm install -g @maxoperf/miniperf@'+latest.slice(2));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+' releases');
    for(const home of ['/','/signal/']){
      await visit(home);
      await headline(page,reduced,home==='/'&&[1440,390].includes(width));
      for(const tag of ['header','footer']){
        const start=page.locator(tag).getByRole('link',{name:'Get started',exact:true});
        assert.ok(await start.isVisible(),home+' '+tag);
        assert.equal(await start.evaluate(a=>new URL(a.href).pathname),'/docs.html');
      }
      assert.equal(await page.getByRole('link',{name:'Home',exact:true}).evaluate(a=>a.pathname),'/');
      assert.ok(await page.locator('.demo figcaption').isHidden());
      assert.equal(await page.locator('.demo [data-copy]').count(),0);
      const playground=await page.locator('#playground').boundingBox();
      const demo=await page.locator('.demo figure').boundingBox();
      assert.equal(demo.x,playground.x);
      assert.equal(demo.width,playground.width);
      const frame=page.frameLocator('#playground');
      await frame.locator('html.embedded').waitFor();
      assert.equal(await frame.locator('#code').evaluate(el=>getComputedStyle(el).scrollbarWidth),'none');
      await page.waitForFunction(()=>{
        const doc=document.querySelector('#playground').contentDocument.documentElement;
        return doc.scrollHeight<=doc.clientHeight && doc.scrollWidth<=doc.clientWidth;
      });
      const lab=page.getByRole('link',{name:'Try the Lab'});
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
    await page.locator('#topics').getByText('Find a slowdown with server metrics',{exact:true}).click();
    assert.match(page.url(),/guide-monitoring.html$/);
    for(const [file,lang] of [['guide-start','bash'],['docs-monitoring-sources','yaml'],['examples-load-lab-k6-js','js']]){
      await visit('/library/'+file+'.html');
      assert.ok(await page.locator('pre[data-language="'+lang+'"] .syn-'+(lang==='yaml'?'name':'keyword')).count());
      assert.equal(await page.locator('.code figure').count(),0);
    }
    await visit('/library/reference.html');
    const openReference=async()=>{
      if(width<=850){
        // The native details element queues toggle after the click. Wait for
        // the menu's revealCurrent handler before measuring the selected row.
        await page.locator('.mobile-menu').evaluate(el=>{
          el.addEventListener('toggle',()=>el.dataset.opened='true',{once:true});
        });
        await page.locator('.navToggle').click();
        await page.locator('.mobile-menu[open][data-opened]').waitFor();
      }
      assert.ok(await menu.isVisible());
    };
    const menu=page.locator('#rail nav[aria-label="Reference"]');
    await openReference();
    const links=await menu.locator('a').evaluateAll(nodes=>nodes.map(a=>a.href));
    // The parts of a category appear in the menu only inside that category.
    const parts=new Set(rows.filter(r=>r.category).map(r=>r.href));
    const entries=(await page.locator('[data-source]').evaluateAll(nodes=>nodes.map(a=>a.href))).filter(href=>!parts.has(new URL(href).pathname.slice(1)));
    assert.ok(links.every(href=>!parts.has(new URL(href).pathname.slice(1))));
    assert.ok(entries.length>0&&entries.every(href=>links.includes(href)));
    assert.equal(new Set(links).size,links.length);
    await menu.locator('summary').filter({hasText:/^All modules$/}).click();
    await menu.locator('a[href$="ref-executors.html"]').click();
    await page.waitForURL(/ref-executors.html$/);
    await openReference();
    await menu.locator('a[href$="ref-executor-external-results-loader.html"]').click();
    await page.waitForURL(/ref-executor-external-results-loader.html$/);
    await openReference();
    const current=menu.locator('details[open] [aria-current="page"]');
    assert.equal(await current.count(),1);
    const bounds=await current.evaluate(link=>{
      const rect=link.getBoundingClientRect(),rail=document.querySelector('#rail');
      const area=(document.querySelector('.mobile-menu').offsetHeight?document.querySelector('#topics'):rail).getBoundingClientRect();
      return {top:rect.top,bottom:rect.bottom,min:Math.max(0,area.top),max:Math.min(innerHeight,area.bottom),overflow:rail.scrollWidth-rail.clientWidth};
    });
    assert.ok(bounds.top>=bounds.min && bounds.bottom<=bounds.max && bounds.overflow<=0,JSON.stringify({width,bounds}));
    await visit('/library/reference.html');
    for(const term of ['assert-jsonpath','assertJsonpath']){
      await search.fill(term);
      await checkResults('reference/journey');
    }
    await search.fill('--authorize-load');
    await checkResults('reference/cli-cloud');
    await visit('/library/ref-executors.html');
    // One page shows every engine with its YAML and a link to its settings.
    const engines=rows.filter(r=>!r.parent&&r.kind==='Executor').length;
    assert.equal(await page.locator('article a[href^="ref-executor-"]').count(),engines);
    assert.ok(await page.locator('article pre[data-language="yaml"]').count()>=engines);
    await visit('/library/ref-cli-ai-discover.html');
    // Nothing runs after this command, so the command and its output are shown in the open without a GIF.
    const capture=page.locator('figure.text-capture');
    assert.equal(await capture.getAttribute('data-capture'),'cmd-ai-discover');
    assert.match(await capture.locator('pre[data-language="bash"]').textContent(),/miniperf ai discover --json/);
    const agents=await capture.locator('pre[data-language="text"]').textContent();
    assert.ok(agents.trim()&&!/usage:|--help/i.test(agents));
    assert.equal(await page.locator('figure img').count(),0);
    await visit('/library/ref-executor-k6.html');
    assert.match(await page.locator('.transcript pre').last().textContent(),/transactions.*(known failures|failed)/);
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
    await locations(page);
    await delayedDownload(page);
    if(width===400||width===1440)await delayedFilters(page);
    await filters(page,visit);
    await discovery(page,visit);
    // Load the bookmarked legacy URL from an article, before returning to docs home.
    await page.goto(new URL('/docs.html#start',base).href);
    await page.waitForURL(/guide-start.html$/);
    await unavailableVideo(page,visit);
    if(width===400||width===1440){
      // A legacy link should work from docs home as well as a fresh navigation.
      await page.goto(new URL('/docs.html#start',base).href);
      await page.waitForURL(/guide-start.html$/);
    }
    if(width<=360||width===400||width===1440)await labCommands(page);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Library verified at '+width+'px, reduced motion '+reduced);
  }
}

// One independent browser per motion preference keeps clipboard checks isolated.
const runs=await Promise.allSettled([false,true].map(async reduced=>{
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
  try{
    // Split the delayed-script and script-free cases between the two browsers.
    for(const width of [390,850,900])await staticNavigation(browser,width,reduced);
    if(reduced)await tagManager(browser);
    else await forwards(browser);
    await verify(browser,reduced);
  }finally{await browser.close()}
}));
const failures=runs.filter(run=>run.status==='rejected').map(run=>run.reason);
if(failures.length)throw new AggregateError(failures,'Library browser checks failed');
