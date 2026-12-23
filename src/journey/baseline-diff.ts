import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import type {Page} from 'playwright-core';

export interface DiffReportEntry {
  scenario:string;step:number;changedRatio:number;
  changedRegions:{x:number;y:number;w:number;h:number}[];
  intent?:{summary:string;role?:string;label?:string};
}
export interface BaselineStore {read(id:string):Promise<Buffer|undefined>;write(id:string,png:Buffer):Promise<void>}
/** The same byte cap the AI evidence screenshot enforces. */
export const MAX_PNG_BYTES=2*1024*1024;

/** Baselines live under .miniperf/baselines/NAME/, next to the project. */
export function fileStore(root:string,name:string):BaselineStore {
  if(!/^[\w.-]{1,64}$/.test(name)||name.startsWith('.')) throw Error('Baseline names use letters, digits, dot, dash and underscore');
  const dir=join(root,'.miniperf','baselines',name);
  const path=(id:string)=>join(dir,id.replace(/[^\w.-]/g,'_')+(/\.\w+$/.test(id)?'':'.png'));
  return {
    read:id=>readFile(path(id)).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return undefined;throw error;}),
    write:async(id,png)=>{await mkdir(dir,{recursive:true});await writeFile(path(id),png);}
  };
}

/** Exact pixel comparison. Changed pixels are grouped into 16px cells and merged per row band into boxes. */
export function compareToBaseline(expected:Buffer,actual:Buffer):
  {changedRatio:number;changedRegions:DiffReportEntry['changedRegions']}|{failure:string} {
  const a=PNG.sync.read(expected),b=PNG.sync.read(actual);
  if(a.width!==b.width||a.height!==b.height)
    return {failure:'baseline is '+a.width+'x'+a.height+' but the page is '+b.width+'x'+b.height};
  let changed=0;
  const cell=16,cols=Math.ceil(a.width/cell);
  const boxes=new Map<number,{x0:number;y0:number;x1:number;y1:number}>();
  for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
    const i=4*(y*a.width+x);
    if(a.data.compare(b.data,i,i+4,i,i+4)===0)continue;
    changed++;
    const key=Math.floor(y/cell)*cols+Math.floor(x/cell);
    const box=boxes.get(key);
    if(box){box.x0=Math.min(box.x0,x);box.y0=Math.min(box.y0,y);box.x1=Math.max(box.x1,x);box.y1=Math.max(box.y1,y);}
    else boxes.set(key,{x0:x,y0:y,x1:x,y1:y});
  }
  // Merge touching cells into one region so a single widget is one entry.
  const regions:{x0:number;y0:number;x1:number;y1:number}[]=[];
  for(const box of boxes.values()){
    const near=regions.find(r=>box.x0<=r.x1+1&&box.x1>=r.x0-1&&box.y0<=r.y1+1&&box.y1>=r.y0-1);
    if(near){near.x0=Math.min(near.x0,box.x0);near.y0=Math.min(near.y0,box.y0);near.x1=Math.max(near.x1,box.x1);near.y1=Math.max(near.y1,box.y1);}
    else regions.push({...box});
  }
  return {changedRatio:Number((changed/(a.width*a.height)).toFixed(6)),
    changedRegions:regions.map(r=>({x:r.x0,y:r.y0,w:r.x1-r.x0+1,h:r.y1-r.y0+1}))};
}

/** Chrome sometimes fails to capture a healthy page. The next capture works. */
export const captureFailed=(error:unknown)=>error instanceof Error&&
  error.message.includes('Protocol error (Page.captureScreenshot): Unable to capture screenshot');

/** CSS-pixel screenshot with `ignore` selectors masked and animations off. */
export async function captureStepScreenshot(page:Page,ignore:string[],limit:number):Promise<Buffer> {
  const deadline=Date.now()+limit;
  const shot=()=>page.screenshot({mask:ignore.map(selector=>page.locator(selector)),maskColor:'#000',scale:'css',animations:'disabled',caret:'hide',timeout:Math.max(1,deadline-Date.now())});
  const png=await shot().catch((error:unknown)=>{
    if(!captureFailed(error)||Date.now()>=deadline) throw error;
    return shot();
  });
  if(png.length>MAX_PNG_BYTES) throw Error('The baseline screenshot is larger than '+MAX_PNG_BYTES+' bytes. Narrow the viewport.');
  return png;
}

export function describeDrift(entry:DiffReportEntry):string {
  const r=entry.changedRegions[0];
  return entry.scenario+': step '+entry.step+(entry.intent?' ('+entry.intent.summary+')':'')+' changed '+
    (entry.changedRatio*100).toFixed(1)+'% of frame'+(r?', region ('+r.x+','+r.y+','+r.w+','+r.h+')':'');
}
