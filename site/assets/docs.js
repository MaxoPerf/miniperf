if(location.pathname.endsWith("/docs.html")&&/^#[a-z-]+$/.test(location.hash)){const key=location.hash.slice(1);const alias={preview:"install","local-agent":"local-agents",internals:"topic-data",examples:"examples"};const page=alias[key]||key;if(["examples","topic-data","start","install","installation","ai","runtime","checkout","forest","selectors","performance","local-agents","agents","sdk","cloud","extension","services","monitoring"].includes(page))location.replace("library/"+(page==="examples"||page==="topic-data"?"":"guide-")+page+".html")}
const root=document.body.dataset.root;
const select=s=>document.querySelector(s);
const toggle=select('.navToggle'),rail=select('#rail');
function revealReference(){
  const link=rail.querySelector('nav[aria-label="Reference"] [aria-current]');
  if(!link||!rail.clientHeight)return;
  const offset=link.getBoundingClientRect().top-rail.getBoundingClientRect().top;
  if(offset<0||offset+link.offsetHeight>rail.clientHeight)rail.scrollTop+=offset-rail.clientHeight/2;
}
revealReference();
function showRail(open){
  rail.classList.toggle('show',open);
  toggle.setAttribute('aria-expanded',String(open));
  if(open)revealReference();
}
for(const d of rail.querySelectorAll('details'))d.ontoggle=()=>{if(d.open)for(const o of rail.querySelectorAll('details[open]'))if(o!==d&&!o.contains(d))o.open=false};
toggle.onclick=()=>showRail(!rail.classList.contains('show'));
document.addEventListener('click',e=>{if(!rail.contains(e.target)&&e.target!==toggle)showRail(false)});
const dialog=select('dialog'),find=select('#find'),matches=select('#matches');
function includes(value,query){
  const text=value.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(word=>text.includes(word));
}
let index;
function search(){
  if(!index)return;
  matches.replaceChildren();
  for(const entry of index){
    if(!includes([entry.title,entry.section,entry.source,entry.headings,entry.terms].join(' '),find.value))continue;
    const link=document.createElement('a');
    link.className='item';link.href=root+entry.href;
    const label=document.createElement('span'),hint=document.createElement('small');
    label.textContent=entry.title;hint.textContent=entry.section+' / '+entry.source;
    label.append(hint);link.append(label);matches.append(link);
  }
  if(!matches.children.length)matches.textContent='No matches. Try a topic, command or filename.';
}
select('.searchOpen').onclick=async()=>{
  dialog.showModal();find.focus();
  try{
    if(!index){
      const response=await fetch(root+'assets/search.json');
      if(!response.ok)throw Error();
      index=await response.json();
    }
    search();
  }catch{matches.textContent='Search could not load. Use the Library to browse all topics.'}
};
find.oninput=search;
dialog.querySelector('form').onsubmit=e=>{
  if(e.submitter?.textContent!=='Close'&&matches.querySelector('a')){
    e.preventDefault();matches.querySelector('a').click();
  }
};
document.addEventListener('keydown',e=>{
  if(e.key==='Escape')showRail(false);
  if(e.key==='/'&&!dialog.open&&e.target.tagName!=='INPUT'){e.preventDefault();select('.searchOpen').click()}
});
const filter=select('.filter input');
function filterLibrary(){
  let total=0;
  for(const section of document.querySelectorAll('.listing')){
    const count=total;
    for(const entry of section.querySelectorAll('.item')){
      entry.hidden=!includes(section.querySelector('h2').textContent+' '+entry.innerText+' '+entry.dataset.source+' '+entry.dataset.terms+' '+entry.textContent,filter.value);
      if(!entry.hidden)total++;
    }
    section.hidden=total===count;
  }
  select('.filter output').textContent=total?total+(total===1?' entry':' entries'):'No matches';
}
if(filter){
  filter.oninput=filterLibrary;
  if(filter.value)filterLibrary();
}
for(const [i,h] of [...document.querySelectorAll('main h2')].entries()){
  if(!h.id)h.id='section-'+(i+1);
  const a=document.createElement('a');a.textContent=h.textContent;a.href='#'+h.id;
  select('.outline nav').append(a);
}
if(!select('.outline nav').children.length)select('.outline').hidden=true;
{const links=[...document.querySelectorAll('.outline nav a')];
if('IntersectionObserver'in window&&links.length){
  const spy=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){for(const l of links)l.classList.toggle('on',l.hash==='#'+e.target.id);const on=select('.outline nav a.on');if(on)on.scrollIntoView({block:'nearest'})}},{rootMargin:'-90px 0px -70% 0px'});
  for(const l of links){const h=document.getElementById(l.hash.slice(1));if(h)spy.observe(h)}
}}
for(const el of document.querySelectorAll('pre>code')){
  if(el.closest('.code'))continue;
  const frame=document.createElement('div'),btn=document.createElement('button');
  btn.dataset.copy='';btn.textContent='Copy';frame.className='code';
  const pre=el.parentElement;pre.replaceWith(frame);frame.append(btn,pre);
}
for(const btn of document.querySelectorAll('[data-md]')){
  btn.onclick=async()=>{
    try{
      const data=await fetch(btn.dataset.md);
      if(!data.ok)throw Error();
      await navigator.clipboard.writeText(await data.text());
      btn.textContent='Copied';
    }catch{btn.textContent='Open Markdown to copy'}
    setTimeout(()=>btn.textContent='Copy for agent',2600);
  };
}
for(const img of document.querySelectorAll('[data-motion]')){
  const btn=img.closest('figure').querySelector('.toggle');
  let playing=false;
  function flip(){
    playing=!playing;
    img.src=img.dataset.motion+(playing?'.gif':'.png');
    btn.textContent=playing?'Stop':'Play';
  }
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)flip();
  btn.onclick=flip;
}
