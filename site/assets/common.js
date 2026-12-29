(()=>{
for(const video of document.querySelectorAll('figure video')){
  const status=document.createElement('span');
  status.setAttribute('role','status');
  const caption=video.closest('figure').querySelector('figcaption');
  const fallbackOnly=caption.hidden;
  caption.prepend(status);
  function checkVideo(){
    status.textContent=video.error||video.networkState===video.NETWORK_NO_SOURCE
      ?'Video unavailable. Open the GIF or still image. ':'';
    if(fallbackOnly)caption.hidden=!status.textContent;
  }
  // Errors on individual sources don't bubble. The player may already have
  // exhausted every source before this deferred script runs.
  video.addEventListener('error',checkVideo,true);
  video.addEventListener('loadedmetadata',checkVideo);
  checkVideo();
}
const apply=({stars,forks,at})=>{
for(const [attr,count] of Object.entries({stars,forks}))document.querySelectorAll('[data-'+attr+']').forEach(el=>{
el.textContent=count.toLocaleString('en-US');el.title='GitHub · checked '+new Date(at).toLocaleString()})};
const key='mp-github-counts';let old;
try{old=JSON.parse(localStorage.getItem(key))}catch{}
if(old&&Number.isInteger(old.stars)&&Number.isInteger(old.forks))apply(old);
if(!old||Date.now()-old.at>120000)fetch('https://api.github.com/repos/MaxoPerf/miniperf',{credentials:'omit',signal:AbortSignal.timeout(6000)}).then(r=>r.ok?r.json():null).then(v=>{
if(!Number.isInteger(v?.stargazers_count)||!Number.isInteger(v?.forks_count))return;
const data={stars:v.stargazers_count,forks:v.forks_count,at:Date.now()};apply(data);localStorage.setItem(key,JSON.stringify(data))
}).catch(()=>{});
const toast=document.createElement('div');toast.setAttribute('role','status');
toast.style.cssText='position:fixed;bottom:22px;left:50%;transform:translateX(-50%);background:var(--ctp-surface0,#313244);color:var(--ctp-text,#cdd6f4);font:600 14px system-ui;z-index:10000;border-radius:8px;box-shadow:0 6px 25px #0002;pointer-events:none';document.body.appendChild(toast);
const markdown=document.querySelector('[data-md]');
const message=document.querySelector('.actions [role=status]');
if(markdown)markdown.hidden=false;

async function articleText(button,signal){
  const response=await fetch(button.dataset.md,{signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
  const type=response.headers.get('content-type')?.split(';')[0].trim();
  if(!response.ok||!/^text\/(?:plain|(?:x-)?markdown)$/i.test(type))throw Error();
  // Some access pages and stale responses are served as successful plain text.
  const bytes=await response.arrayBuffer();
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const hex=Array.from(hash,byte=>byte.toString(16).padStart(2,'0')).join('');
  if(!bytes.byteLength||hex!==button.dataset.mdSha256)throw Error();
  return new TextDecoder().decode(bytes);
}

let timer,active,writing;
function clearToast(){
  toast.textContent='';
  toast.style.padding='0';
}
function cancelCopy(){
  active?.abort();
  markdown?.removeAttribute('aria-disabled');
  if(message)message.textContent='';
  clearTimeout(timer);
  clearToast();
}
window.addEventListener('pagehide',cancelCopy);
document.addEventListener('copy',cancelCopy);
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-copy],[data-md]');
  if(!button||button.hasAttribute('aria-disabled'))return;
  cancelCopy();
  active=new AbortController();
  const {signal}=active;
  const article=button===markdown;
  let text;
  try{
    if(article){
      message.textContent='Copying…';
      button.setAttribute('aria-disabled','true');
      text=await articleText(button,signal);
    }else{
      text=button.dataset.copy||button.parentElement.querySelector('code')?.textContent;
      if(!text)return;
    }
    // A clipboard write already handed to the browser cannot be aborted.
    // Wait for it before issuing the newest write and discard superseded reads.
    if(writing)await writing.catch(()=>{});
    if(signal.aborted)return;
    writing=navigator.clipboard.writeText(text);
    await writing;
    // The timer keeps an error in tracking away from the copy.
    if(!article)setTimeout(()=>window.trackCopy?.(text,'button'));
    if(signal.aborted)return;
    if(article)message.textContent='Copied';
    else{
      toast.textContent='Copied to clipboard';
      toast.style.padding='12px 20px';
      timer=setTimeout(clearToast,1800);
    }
  }catch{
    if(signal.aborted)return;
    if(article)message.textContent='Copy unavailable. Open Markdown to copy the text.';
    else window.prompt('Copy this text',text);
  }finally{
    if(article&&!signal.aborted)button.removeAttribute('aria-disabled');
  }
});
if(matchMedia('(prefers-reduced-motion: reduce)').matches)for(const img of document.images)if(img.src.endsWith('.gif'))img.src=img.src.slice(0,-3)+'png';
})();
