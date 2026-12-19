(()=>{
for(const video of document.querySelectorAll('figure video')){
  const status=document.createElement('span');
  status.setAttribute('role','status');
  video.closest('figure').querySelector('figcaption').prepend(status);
  function checkVideo(){
    status.textContent=video.error||video.networkState===video.NETWORK_NO_SOURCE
      ?'Video unavailable. Open the GIF or still image. ':'';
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
let timer;
document.addEventListener('click',async e=>{
const target=e.target.closest('[data-copy]');if(!target)return;
const text=target.dataset.copy||target.parentElement.querySelector('code')?.textContent;
if(!text)return;
try{await navigator.clipboard.writeText(text);toast.textContent='Copied to clipboard'}catch{window.prompt('Copy this text',text);return}
toast.style.padding='12px 20px';clearTimeout(timer);timer=setTimeout(()=>{toast.textContent='';toast.style.padding='0'},1800);
});
if(matchMedia('(prefers-reduced-motion: reduce)').matches)for(const img of document.images)if(img.src.endsWith('.gif'))img.src=img.src.slice(0,-3)+'png';
})();
