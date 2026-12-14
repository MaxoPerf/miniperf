// Run against a local build served with a static HTTP server.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';

const base=process.argv[2];
const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
try{
  for(const width of [320,390,1440]){
    const page=await browser.newPage({viewport:{width,height:930},reducedMotion:width===320?'reduce':'no-preference'});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(5000);
    await page.route('**/*',route=>new URL(route.request().url()).origin===new URL(base).origin?route.continue():route.abort());
    const visit=async path=>{
      await page.goto(new URL(path,base).href);
      if(path!=='/signal/'){
        const section=/^\/library\/(reference|commands|executors|ref-.*|docs-.*)\.html$/.test(path)?'Reference':'Docs';
        assert.equal(await page.locator('.brand span').textContent(),section);
        assert.equal(await page.locator('.navToggle').textContent(),section);
        assert.ok((await page.title()).endsWith('MiniPerf '+section));
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+' '+path);
    };
    await visit('/signal/');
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
      if(process.env.CAPTURE_DIR)await page.screenshot({path:process.env.CAPTURE_DIR+'/'+width+'-'+path.split('/').pop()+'.png'});
    }
    assert.ok(await page.locator('article').evaluate(el=>el.querySelector('figure').previousElementSibling.tagName==='DIV'));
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
    assert.equal((await tour.getAttribute('src')).endsWith('.gif'),width!==320);
    await page.locator('.toggle').click();
    assert.equal((await tour.getAttribute('src')).endsWith('.gif'),width===320);
    await page.locator('.searchOpen').click();
    await page.getByLabel('Search all docs').fill('journey internals');
    await page.locator('dialog').getByText('How a native journey runs').click();
    assert.match(page.url(),/docs-journey-internals.html$/);
    if(width<=850)await page.locator('.navToggle').click();
    await page.locator('#rail summary').filter({hasText:'Monitoring'}).click();
    await page.getByText('Monitor a slowdown',{exact:true}).click();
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
    assert.equal(await page.locator('[data-source^="reference/executor-"]').count(),29);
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
      assert.equal((await clip.getAttribute('src')).endsWith('.gif'),width!==320);
      await page.locator('.toggle').nth(i).click();
      await clip.evaluate(img=>img.decode());
      assert.equal((await clip.getAttribute('src')).endsWith('.gif'),width===320);
    }
    const stills=page.locator('article a > img');
    assert.equal(await stills.count(),2);
    assert.ok(await stills.evaluateAll(images=>images.every(img=>img.naturalWidth===1010 && img.src===img.parentElement.href)));
    await page.goto(new URL('/docs.html?theme=signal#checkout',base).href);
    await page.waitForURL(/guide-checkout.html$/);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Library verified at '+width+'px');
  }
}finally{await browser.close()}
