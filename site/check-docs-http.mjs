// Check the served site independently of client JavaScript. Optionally pair an Astro origin.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const base=new URL(process.argv[2]);
const academy=process.argv[3];
const {destinations}=JSON.parse(readFileSync('site/navigation.json'));
const pages=new Map(),assets=new Set(),fragments=new Map();
async function get(path,origin=base){
  const url=new URL(path,origin);
  assert.equal(url.origin,new URL(origin).origin);
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  assert.equal(response.status,200,url.href+' '+response.status);
  return response;
}
function enqueue(link,from){
  const url=new URL(link,new URL(from,base));
  if(url.origin!==base.origin&&url.origin!=='https://miniperf.io')return;
  const path=url.pathname;
  if(url.hash)fragments.set(path+url.hash,from);
  if(!pages.has(path))assets.add(path);
}
const index=await (await get('assets/search.json')).json();
const sitemap=await (await get('sitemap.xml')).text();
const listed=new Set([...sitemap.matchAll(/<loc>https:\/\/miniperf\.io(\/[^<]*)<\/loc>/g)].map(m=>m[1]));
assert.ok(listed.size>0);
for(const path of ['/', '/signal/', '/signal/playground.html','/library/', ...listed,...Object.values(destinations)])enqueue(path,'/');
for(const row of index){
  enqueue(row.href,'/');
  if(row.parent)continue;
  assert.equal(listed.has('/'+row.href),row.kind!=='Source'&&!row.supporting,row.href);
}
const handbook=await (await get('llms-full.txt')).text();
const agents=await (await get('llms.txt')).text();
for(const [,link] of agents.matchAll(/\]\(([^)]+)\)/g))enqueue(link,'/');
if(academy){
  for(const name of ['fundamentals','executors-catalog']){
    const html=await (await get('/docs/academy/by-engine/miniperf-'+name+'/',academy)).text();
    assert.match(html,/<h1\b[^>]*>[^<]*MiniPerf/i);
    assert.ok(html.includes('multi_executor'));
    const urls=[...html.matchAll(/href="https:\/\/miniperf\.io(\/library\/[^"]+)"/g)].map(m=>m[1]);
    for(const page of ['ref-journey','ref-workload','ref-browser','executors']){
      assert.ok(urls.some(link=>link.split('#')[0]==='/library/'+page+'.html'),name+' → '+page);
    }
    for(const link of urls)enqueue(link,name);
  }
}
async function inspect(path){
  const response=await get(path);
  if(!/(\.html?|\.md|\.txt|\/)$/.test(path)){
    const bytes=await response.arrayBuffer();
    assert.ok(bytes.byteLength,path);
    if(path.endsWith('.zip'))assert.equal(Buffer.from(bytes,0,2).toString(),'PK',path);
    return;
  }
  const text=await response.text();
  if(path.endsWith('.md')){
    assert.ok(text&&handbook.includes(text),path+' differs from agent handbook');
    for(const [,link] of text.replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g,'').matchAll(/\]\(([^)\s]+)\)/g)){
      if(!link.startsWith('#'))enqueue(link,path);
    }
  }else if(!path.endsWith('.txt')){
    assert.match(text,/<html\b/i,path);
    pages.set(path,text);
    assert.equal((text.match(/<script defer src="(?:\.\.\/)?assets\/tag-manager\.js">/g)||[]).length,1,path);
    assert.match(text,/<link rel="icon" type="image\/svg\+xml" href="(?:\.\.\/)?assets\/miniperf\.svg">/,path);
    for(const [,link] of text.matchAll(/<(?:a|img|script|source|link|video)\b[^>]*?\s(?:href|src)="([^"]+)"/g)){
      enqueue(link,path);
    }
  }
}
const checked=new Set();
while(assets.size){
  const paths=[...assets].filter(p=>!checked.has(p));
  assets.clear();
  for(let i=0;i<paths.length;i+=5){
    const batch=paths.slice(i,i+5);
    batch.forEach(p=>checked.add(p));
    await Promise.all(batch.map(inspect));
  }
}
for(const [target,from] of fragments){
  const [path,id]=target.split('#');
  assert.ok(pages.get(path)?.includes('id="'+decodeURIComponent(id)+'"'),from+' → '+target);
}
for(const path of ['/','/signal/']){
  for(const tag of ['header','footer']){
    const part=pages.get(path).split('<'+tag)[1]?.split('</'+tag+'>')[0];
    assert.match(part,/href="(?:\.\.\/)?(?:docs|library\/guide-first-api)\.html"[^>]*>Get started/i);
    if(tag==='header')assert.match(part,/href="(?:\.\.?)\/"[^>]*>Home/i);
    assert.match(part,/href="https:\/\/maxoperf\.com\/">by MaxoPerf/);
    assert.match(part,/href="https:\/\/maxoperf\.com\/">MaxoPerf/);
  }
}
const start=pages.get('/docs.html');
for(const target of ['guide-first-api','guide-performance','guide-start','guide-compilation','executors','guide-agents','ref-journey','ref-workload']){
  assert.ok(start.includes('href="library/'+target+'.html"'),target);
}
const extension=pages.get('/library/guide-extending.html');
for(const hub of ['guides','examples','reference']){
  assert.ok(pages.get('/library/'+hub+'.html').includes('guide-extending.html'),hub);
}
const body=extension.split('<article>')[1].split('</article>')[0];
for(const topic of ['sdk','provider','examples-'])assert.match(body,new RegExp('href="[^"]*'+topic,'i'));
console.log('Verified',checked.size,'HTTP resources and',fragments.size,'fragments',academy?'with Academy links':'');
