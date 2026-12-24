function redirectBookmark(){
  if(!location.pathname.endsWith('/docs.html')||!/^#[a-z-]+$/.test(location.hash))return;
  const key=location.hash.slice(1);
  const alias={preview:'installation','local-agent':'local-agents',install:'installation',ai:'compilation',agents:'mcp',sdk:'extending',cloud:'exchange',internals:'topic-data'};
  const page=alias[key]||key;
  if(['examples','topic-data'].includes(page))location.replace('library/'+page+'.html');
  else if(['start','installation','compilation','runtime','checkout','forest','selectors','performance',
    'local-agents','mcp','extending','exchange','extension','services','monitoring'].includes(page)){
    location.replace('library/guide-'+page+'.html');
  }
}
redirectBookmark();
window.addEventListener('hashchange',redirectBookmark);
const root=document.body.dataset.root;
const select=s=>document.querySelector(s);
const rail=select('#rail'),menu=select('.mobile-menu');
function revealCurrent(){
  const link=rail.querySelector('nav:not(.destinations) [aria-current]');
  if(!link||!link.offsetHeight)return;
  const scroller=menu.offsetHeight?select('#topics'):rail;
  const offset=link.getBoundingClientRect().top-scroller.getBoundingClientRect().top;
  if(offset<0||offset+link.offsetHeight>scroller.clientHeight)scroller.scrollTop+=offset-scroller.clientHeight/2;
}
menu.addEventListener('toggle',revealCurrent);
revealCurrent();

function focusAnchor(){
  let target;
  try{target=document.getElementById(decodeURIComponent(location.hash.slice(1)))}catch{return}
  // This section has a new home. Its old address stays useful.
  const home=target?.querySelector(':scope>a[data-moved]');
  if(home)return location.replace(home.href);
  if(!target||!target.closest('main'))return;
  // Some generated references use an empty anchor immediately before a property.
  if(target.matches('a:empty'))target=target.closest('td')||target.nextElementSibling||target.parentElement;
  target.tabIndex=-1;
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'start',behavior:'instant'});
}
window.addEventListener('hashchange',focusAnchor);
// Fragment navigation may clear focus after a deferred script runs. Respect early input.
window.addEventListener('pageshow',()=>{
  if(location.hash&&document.activeElement===document.body)focusAnchor();
});
const outlineLinks=[...document.querySelectorAll('.outline nav a')];
if('IntersectionObserver' in window&&outlineLinks.length){
  const spy=new IntersectionObserver(changes=>{
    for(const entry of changes)if(entry.isIntersecting){
      for(const link of outlineLinks)link.classList.toggle('on',link.hash==='#'+entry.target.id);
      const current=select('.outline nav a.on');
      if(current)current.parentElement.scrollTop=current.offsetTop-current.parentElement.clientHeight/2;
    }
  },{rootMargin:'-90px 0px -70% 0px'});
  for(const link of outlineLinks){
    const heading=document.getElementById(decodeURIComponent(link.hash.slice(1)));
    if(heading)spy.observe(heading);
  }
}

const dialog=select('dialog'),find=select('#find'),matches=select('#matches');
const statusLine=select('dialog [role=status]'),recovery=select('#recovery'),opener=select('.searchOpen');
let index,request,returnFocus,selected;
function includes(value,query){
  const text=value.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(word=>text.includes(word));
}
function rank(entry,query){
  if(query){
    const exact=[entry.title,...entry.aliases,entry.title.replace(/^miniperf /,'')];
    if(exact.some(term=>term.toLowerCase()===query))return entry.parent?0:1;
    if(entry.terms.toLowerCase().split(/\s+/).includes(query))return 2;
  }
  return includes([entry.title,entry.section,entry.source,entry.format,entry.topic,...entry.aliases,
    entry.headings,entry.terms].join(' '),query)?3:-1;
}
function search(){
  if(!index)return;
  const query=find.value.trim().toLowerCase();
  matches.replaceChildren();
  selected=null;
  find.removeAttribute('aria-activedescendant');
  if(!query){
    statusLine.textContent='Try a topic, command or filename. Use ↑ and ↓ to choose a result.';
    return;
  }
  const buckets=[[],[],[],[]];
  for(const entry of index){
    if(entry.supporting)continue;
    const score=rank(entry,query);
    if(score>=0)buckets[score].push(entry);
  }
  let count=0;
  for(const [score,bucket] of buckets.entries()){
    const groups=new Map();
    for(const entry of bucket){
      const type=entry.project?'Project':entry.kind;
      if(!groups.has(type)){
        const group=document.createElement('div'),label=document.createElement('strong');
        group.setAttribute('role','group');
        group.setAttribute('aria-label',type);
        label.textContent=(score<2?'Exact match · ':'')+type;
        group.append(label);
        matches.append(group);
        groups.set(type,group);
      }
      const link=document.createElement('a'),hint=document.createElement('small');
      link.className='item';
      link.id='match-'+(++count);
      link.setAttribute('role','option');
      link.tabIndex=-1;
      link.href=root+entry.href;
      link.textContent=entry.title;
      hint.textContent=[...new Set([entry.destination,entry.format,entry.topic,entry.source])].join(' / ');
      link.append(hint);
      groups.get(type).append(link);
    }
  }
  statusLine.textContent=count?count+(count===1?' result':' results'):'No matches. Try a topic, command or filename.';
  dialog.scrollTop=0;
}
async function loadSearch(){
  find.focus();
  if(index)return search();
  request?.abort();
  const controller=request=new AbortController();
  statusLine.textContent='Loading search…';
  recovery.hidden=true;
  try{
    const response=await fetch(root+'assets/search.json',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)])});
    if(!response.ok)throw Error();
    const rows=await response.json();
    if(controller.signal.aborted||!dialog.open)return;
    if(!Array.isArray(rows)||!rows.length||!rows.every(row=>row&&/^library\/[\w.-]+\.html(?:#[^\s]+)?$/.test(row.href)
      &&['title','kind','destination','topic','source','terms'].every(key=>typeof row[key]==='string')
      &&Array.isArray(row.aliases)&&row.aliases.every(alias=>typeof alias==='string')))throw Error();
    // A project may open on a README. Search by its runnable formats.
    for(const row of rows)if(row.projectFormats){
      if(!Array.isArray(row.projectFormats)||!row.projectFormats.every(format=>typeof format==='string'))throw Error();
      row.format=row.projectFormats.join(', ');
    }
    index=rows;
    search();
  }catch{
    if(controller.signal.aborted||!dialog.open)return;
    statusLine.textContent='Search unavailable. Try again or browse by topic.';
    recovery.hidden=false;
  }
}
function openSearch(trigger){
  returnFocus=trigger;
  dialog.showModal();
  loadSearch();
}
opener.onclick=()=>openSearch(opener);
opener.hidden=false;
select('dialog form button').onclick=()=>dialog.close();
select('#recovery button').onclick=loadSearch;
dialog.onclose=()=>{
  if(dialog.open)return;
  request?.abort();
  if(returnFocus){
    returnFocus.focus({preventScroll:true});
    returnFocus.scrollIntoView({block:'nearest',behavior:'instant'});
  }
};
find.oninput=search;
find.onkeydown=event=>{
  if(event.isComposing)return;
  if(event.key==='Enter'){
    event.preventDefault();
    (selected||matches.querySelector('a'))?.click();
  }
  if(!['ArrowDown','ArrowUp'].includes(event.key))return;
  event.preventDefault();
  const links=[...matches.querySelectorAll('a')];
  if(!links.length)return;
  const down=event.key==='ArrowDown';
  const position=selected?links.indexOf(selected):down?-1:0;
  selected?.classList.remove('selected');
  selected?.setAttribute('aria-selected','false');
  selected=links[(position+(down?1:-1)+links.length)%links.length];
  selected.classList.add('selected');
  selected.setAttribute('aria-selected','true');
  find.setAttribute('aria-activedescendant',selected.id);
  selected.scrollIntoView({block:'nearest',behavior:'instant'});
};
matches.addEventListener('click',event=>{
  const link=event.target.closest('a');
  if(!link||event.ctrlKey||event.metaKey||event.shiftKey)return;
  returnFocus=null;
  dialog.close();
  if(link.href===location.href){
    event.preventDefault();
    if(link.hash)focusAnchor();
    else{
      const article=select('#content');
      article.focus({preventScroll:true});
      article.scrollIntoView({block:'start',behavior:'instant'});
    }
  }
});
document.addEventListener('keydown',event=>{
  if(event.isComposing)return;
  if(event.key==='Escape'){
    if(dialog.open){
      event.preventDefault();
      dialog.close();
    }else if(menu.open&&rail.contains(event.target)){
      menu.open=false;
      select('.navToggle').focus();
    }
    return;
  }
  if(dialog.open||event.altKey||event.target.isContentEditable||event.target.matches('input,textarea,select'))return;
  if((event.key==='/'&&!event.metaKey&&!event.ctrlKey)||((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k')){
    event.preventDefault();
    openSearch(event.target===document.body?opener:event.target);
  }
});

const filter=select('.filter input[type=search]');
if(filter){
  const facets=[...document.querySelectorAll('.facets input')];
  const projects=!!select('.facets');
  const sections=[...document.querySelectorAll('.listing')].map(section=>({
    section,heading:section.querySelector('h2'),
    rows:[...section.querySelectorAll('.item')].map(item=>({
      item,values:projects?JSON.parse(item.dataset.facets):{},
      text:[section.querySelector('h2').textContent,item.textContent,item.dataset.source,item.dataset.terms].join(' ')
    }))
  }));
  function filterLibrary(){
    const selected=new Map();
    for(const box of facets)if(box.checked){
      if(!selected.has(box.name))selected.set(box.name,[]);
      selected.get(box.name).push(box.value);
    }
    let total=0;
    const choices=[...selected];
    for(const {section,heading,rows} of sections){
      const before=total;
      for(const {item,values,text} of rows){
        item.hidden=!includes(text,filter.value)||!choices.every(([key,options])=>options.some(value=>values[key].includes(value)));
        if(!item.hidden)total++;
      }
      section.hidden=before===total;
      for(const link of document.querySelectorAll('nav a[href="#'+heading.id+'"]'))link.hidden=section.hidden;
    }
    for(const summary of document.querySelectorAll('.facets summary')){
      const count=summary.parentElement.querySelectorAll(':checked').length;
      summary.dataset.count=count?' ('+count+')':'';
    }
    const label=projects?(total===1?' project':' projects'):(total===1?' entry':' entries');
    select('.filter output').textContent=total?total+label:projects?'No matching projects. Clear filters.':'No matches';
  }
  const groups=[...document.querySelectorAll('.facets details')];
  const names=new Set([filter.name,...facets.map(box=>box.name)]);
  function readFilters(initial=false){
    const params=new URLSearchParams(location.search);
    // Native defaults initialize only controls the reader hasn't already edited.
    filter[initial?'defaultValue':'value']=params.get(filter.name)||'';
    for(const box of facets)box[initial?'defaultChecked':'checked']=params.getAll(box.name).includes(box.value);
  }
  function saveFilters(project){
    const url=new URL(location.href);
    for(const name of names)url.searchParams.delete(name);
    if(filter.value)url.searchParams.set(filter.name,filter.value);
    for(const box of facets)if(box.checked)url.searchParams.append(box.name,box.value);
    history.replaceState({project,scroll:scrollY,open:groups.map(group=>group.open)},'',url);
  }
  select('.filter').addEventListener('input',()=>{
    filterLibrary();
    saveFilters();
  });
  const clear=select('.clear');
  clear.hidden=false;
  clear.onclick=()=>{
    filter.value='';
    for(const box of facets)box.checked=false;
    for(const group of groups)group.open=false;
    filterLibrary();
    saveFilters();
    filter.focus();
  };
  document.addEventListener('click',event=>{
    const link=event.target.closest('a[href]');
    if(!link||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||link.hasAttribute('download'))return;
    saveFilters(link.dataset.project);
  });
  function restoreFilters(){
    const saved=history.state;
    readFilters();
    if(saved?.open)groups.forEach((group,i)=>group.open=saved.open[i]);
    filterLibrary();
    if(saved?.project){
      const item=[...document.querySelectorAll('[data-project]')].find(item=>item.dataset.project===saved.project);
      item?.focus({preventScroll:true});
      window.scrollTo({top:saved.scroll,behavior:'instant'});
    }
  }
  window.addEventListener('pageshow',restoreFilters);
  // An outline jump creates a same-document history entry without a pageshow.
  window.addEventListener('popstate',restoreFilters);
  readFilters(true);
  if(filter.value!==filter.defaultValue||facets.some(box=>box.checked!==box.defaultChecked))saveFilters();
  filterLibrary();
}

for(const el of document.querySelectorAll('pre>code')){
  if(el.closest('.code'))continue;
  const frame=document.createElement('div'),btn=document.createElement('button');
  btn.dataset.copy='';btn.textContent='Copy';frame.className='code';
  const pre=el.parentElement;pre.replaceWith(frame);frame.append(btn,pre);
}
const reduce=matchMedia('(prefers-reduced-motion: reduce)');
let stop;
function stopAll(){
  stop?.();
  for(const video of document.querySelectorAll('video'))video.pause();
}
reduce.addEventListener('change',()=>{if(reduce.matches)stopAll()});
for(const video of document.querySelectorAll('video')){
  video.onplay=()=>stop?.();
}
for(const img of document.querySelectorAll('img[data-motion]')){
  const figure=img.closest('figure'),button=figure.querySelector('.toggle');
  const caption=figure.querySelector('figcaption'),base=img.dataset.motion;
  const status=document.createElement('span');
  status.setAttribute('role','status');
  caption.append(status);
  if(!caption.querySelector('a')){
    const link=document.createElement('a');
    link.href=base+'.gif';
    link.textContent='Full-size GIF';
    caption.insertBefore(link,button);
  }
  const poster=document.createElement('a');
  poster.href=base+'.png';
  poster.textContent='Still image';
  caption.insertBefore(poster,button);
  function pause(){
    stop=null;
    img.src=base+'.png';
    button.textContent='Play';
  }
  function play(){
    stopAll();
    status.textContent='';
    img.src=base+'.gif';
    button.textContent='Stop';
    stop=pause;
  }
  img.onerror=()=>{
    if(stop===pause){
      pause();
      status.textContent='Recording unavailable. Read the example or open the full-size GIF.';
    }else if(!status.textContent)status.textContent='Preview unavailable. Play the recording or read the example.';
  };
  if(img.complete&&!img.naturalWidth)img.onerror();
  button.onclick=()=>stop===pause?pause():play();
  if(!stop&&!reduce.matches)play();
}
