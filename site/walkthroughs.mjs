// Render illustrated, offline walkthroughs. No test traffic or simulated measurements.
import {chromium} from 'playwright-core';
import {mkdtemp,readFile,rm,mkdir,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const tours={
  checkout:['Guest checkout',['Choose a book','Open Eco Handbook','catalog'],['Check the image','Compare the cover photo with the intent','photo'],['Compile checkout','Inspect all 21 actions before replay','cart'],['Verify the result','Save the order ID after confirmation','confirmed']],
  ai:['Intent to replay',['Write the goal','- ai: Click Reserve book'],['Compile with a browser','miniperf compile live.yaml --live'],['Review the target','Inspect the saved actions in live.lock.yaml'],['Replay the plan','miniperf run live.yaml --frozen']],
  browser:['Browser assertions',['Try the stable ID','locators: [{by: id, value: status}, …]'],['Keep a CSS fallback','{by: css, value: "output"}'],['Check the matched element','expected: Reserved']],
  agents:['Agent workspace',['Connect a local agent','miniperf mcp --workspace .'],['Check the draft','project_validate'],['Inspect permissions','Review the target and tool grants'],['Approve one test','Check the result and explain any failure']],
  load:['Local load lab',['Start the loopback target','node examples/load-lab/server.mjs'],['Choose a workload','k6  /  JMeter  /  Gatling  /  Locust'],['Supply a CSV row','items.csv  →  ?item=atlas'],['Check the request','Compare the target log with the run report']],
  cloud:['Project exchange',['Check for differences','miniperf cloud diff …'],['Preview the revision','miniperf cloud push … --json'],['Approve the exact copy','--apply --revision REVISION --base new'],['Review a separate launch','Confirm location, cost and approved load']],
  tools:['Custom tools',['Name the callable tool','inventory.policy'],['Pin the MCP resource','resource: warehouse://books/policy'],['Save the returned value','- call: inventory.policy\n  save: policy'],['Check the result','Reserve only books in stock.']],
  setup:['Tool resolution',['Choose the executor','executor: jmeter'],['Resolve the executable','Configured path  →  PATH  →  managed cache'],['Verify a download','Compare the archive with its pinned SHA-256'],['Check the prerequisites','Verify Java before starting JMeter']],
  data:['Shared flows',['Declare the outputs','outputs: [book, media]'],['Reuse a nested flow','- use: ./catalog-entry.yaml'],['Map its output names','save: {id: book, format: media}'],['Read the selected book','url: ${config.origin}/books/${book}']],
  monitoring:['Bookstore monitoring',['Hold two users','Observe the Books transaction each second'],['Baseline','Target 80 ms   /   Mean 81 ms   /   24 requests'],['Delay injected','Target 450 ms   /   Mean 452 ms   /   4 requests'],['Recovery','Target 80 ms   /   Mean 81 ms   /   24 requests']],
  results:['Inspect a run',['Select the run','Open the output directory from the CLI'],['Check the verdict','Find the failed step and its scenario'],['Compare evidence','Review the request, response and assertion'],['Reproduce locally','Run the same YAML with the reviewed lock']],
};
Object.assign(tours,JSON.parse(await readFile('guide-tours.json')));
const out='assets/tours';
await mkdir(out,{recursive:true});
const tmp=await mkdtemp(join(tmpdir(),'walkthroughs-'));
const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
try{
  const page=await browser.newPage({viewport:{width:920,height:376}});
  await page.goto('about:blank');
  await page.setContent(`<style>*{box-sizing:border-box}body{margin:0;padding:38px 44px;background:#141a19;color:#eff4e9;font:21px system-ui}header{display:flex;justify-content:space-between;color:#c4cfc9;font:18px monospace}strong{color:#d5fb55}main{display:flex;align-items:center;height:255px;gap:14px}section{flex:1;min-width:0}h1{font-size:38px;letter-spacing:-1.3px;line-height:1.13;margin:0 0 24px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:23px/1.48 monospace;margin:0;color:#d9fc62}img{width:375px;height:228px;object-fit:contain}footer{display:flex;gap:8px}i{height:5px;border-radius:4px;background:#3d4845;flex:1}i.on{background:#d5fb55}</style><header><span></span><strong></strong></header><main><section><h1></h1><pre></pre></section><img hidden></main><footer></footer>`);
  if(process.argv[2])Object.assign(tours,JSON.parse(await readFile(process.argv[2])));
  for(const [key,[title,...steps]] of Object.entries(tours)){
    if(process.argv[2]&&!key.startsWith('example-'))continue;
    if(!/^[a-z0-9-]+$/.test(key))throw Error(key);
    for(const [i,[heading,line,picture]] of steps.entries()){
      const src=picture?'data:image/jpeg;base64,'+(await readFile('assets/shop/'+picture+'.jpg')).toString('base64'):'';
      await page.evaluate(async({title,i,n,heading,line,src})=>{
        const el=s=>document.querySelector(s);
        el('span').textContent='MiniPerf   /   '+title;
        el('strong').textContent='0'+(i+1)+'   /   0'+n;
        el('h1').textContent=heading;el('pre').textContent=line;
        el('img').hidden=!src;if(src){el('img').src=src;await el('img').decode()}
        el('footer').innerHTML=Array.from({length:n},(_,j)=>j<=i?'<i class="on"></i>':'<i></i>').join('');
        for(let size=23;el('section').offsetHeight>238&&size>=15;size--)el('pre').style.fontSize=size+'px';
        if(el('section').offsetHeight>249||document.body.scrollWidth>920)throw Error('Overflow '+title);
      },{title,i,n:steps.length,heading,line,src});
      await page.screenshot({path:join(tmp,i+'.png')});
    }
    await copyFile(join(tmp,'0.png'),out+'/'+key+'.png');
    execFileSync('ffmpeg',['-v','error','-y','-threads','2','-framerate','1/3','-i',tmp+'/%d.png','-frames:v',String(steps.length),'-filter_complex_threads','1','-filter_complex','split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none','-final_delay','300','-loop','0',out+'/'+key+'.gif']);
  }
}finally{await browser.close();await rm(tmp,{recursive:true,force:true})}
