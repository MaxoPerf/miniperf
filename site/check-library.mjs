// Run against a local build served with a static HTTP server.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';

const base=process.argv[2];
const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
try{
  for(const width of [320,390,1440]){
    const page=await browser.newPage({viewport:{width,height:820}});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(5000);
    await page.route('**/*',route=>new URL(route.request().url()).origin===new URL(base).origin?route.continue():route.abort());
    await page.goto(new URL('/signal/',base).href);
    await page.getByText('Browse the developer library').click();
    const search=page.getByRole('searchbox');
    await search.fill('jmeter grpc');
    assert.equal(await page.locator('[data-source]:visible').count(),1);
    await search.fill('zzzz-no-match');
    assert.match(await page.getByRole('status').textContent(),/No matches/);
    await search.fill('SDK extension');
    await page.getByText('MiniPerf extension SDK').click();
    assert.match(page.url(),/packages-sdk-README.html$/);
    await page.getByText('Guides',{exact:true}).click();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(width>800){
      await page.getByLabel('Search all docs').fill('journey internals');
      await page.getByText('How a native journey runs').click();
      assert.match(page.url(),/docs-journey-internals.html$/);
    }else{
      await page.getByText('Library',{exact:true}).click();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Library verified at '+width+'px');
  }
}finally{await browser.close()}
