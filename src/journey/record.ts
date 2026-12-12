import {randomUUID} from 'node:crypto';
import {link,lstat,open,unlink} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import type {Page} from 'playwright-core';
import {stringify} from 'yaml';
import {z} from 'zod';
import {launchBrowser} from './browser.js';

const help = `miniperf record URL --output FILE [--browser NAME] [--executable PATH]
  Record clicks, typing, Enter and selections in a local browser.
  Keep credentials out of the URL. Ordinary field values are saved in the project.
  Use --private to replace all typed values with named secret references.
  Press Enter or Ctrl+C in the terminal, or close the tab, to save.`;

function startURL(value:string) {
  let url:URL;
  try {url=new URL(value);} catch {throw Error('Expected an HTTP or HTTPS URL');}
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password ||
      /password|passwd|secret|token|key|auth|session|code|credential/i.test([...url.searchParams.keys(),url.hash].join(' ')))
    throw Error('Use an HTTP or HTTPS starting URL without credentials or sensitive parameters');
  return url.href;
}

function install({binding,privateValues}:{binding:string;privateValues:boolean}) {
  if (window!==window.top) return;
  const emit = (window as unknown as Record<string,(event:unknown)=>Promise<void>>)[binding];
  function selector(element:Element) {
    const testId=element.getAttribute('data-testid');
    if (testId && document.querySelectorAll('[data-testid='+CSS.escape(testId)+']').length===1) return {testId};
    const chain:string[]=[];
    for (let node:Element|null=element;node;node=node.parentElement) {
      const tag=node.localName;
      const name=node.getAttribute('name');
      const preferred=node.id?'#'+CSS.escape(node.id):name?tag+'[name='+CSS.escape(name)+']':null;
      if (preferred && document.querySelectorAll(preferred).length===1) {
        chain.unshift(preferred);
        break;
      }
      const siblings=node.parentElement?Array.from(node.parentElement.children).filter(s=>s.localName===tag):[];
      chain.unshift(siblings.length>1?tag+':nth-of-type('+(siblings.indexOf(node)+1)+')':tag);
      if (document.querySelectorAll(chain.join(' > ')).length===1) break;
    }
    return {css:chain.join(' > ')};
  }
  function capture(event:Event) {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    let element=event.target;
    if (event.type==='click') {
      element=element.closest('button,a,[role=button],[role=link],input,textarea,select,label')??element;
      if (element.matches('textarea,select,label,option,input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=reset],[type=image])')) return;
      void emit({kind:'click',target:selector(element)});
    } else if (event instanceof KeyboardEvent) {
      if (event.key==='Enter' && element instanceof HTMLInputElement && !event.isComposing)
        void emit({kind:'press',target:selector(element)});
    } else if (element instanceof HTMLSelectElement) {
      if(event.type==='change') void emit({kind:'select',target:selector(element),value:element.value});
    } else if (event.type==='input' && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
      if (element.matches('input[type=checkbox],input[type=radio],input[type=file],input[type=range],input[type=color]')) return;
      const hints=['type','name','id','autocomplete','placeholder','aria-label','data-testid'].map(attr=>element.getAttribute(attr)).join(' ');
      const sensitive=privateValues || /password|passwd|passcode|pwd|token|secret|api.?key|credit|card|cc-|cvv|cvc|pin\b|one.time|otp|ssn|authorization/i.test(hints);
      // Do not transport sensitive values across the browser binding.
      void emit({kind:'type',target:selector(element),...(sensitive?{secret:element.type==='password'?'PASSWORD':'PRIVATE_INPUT'}:{value:element.value})});
    }
  }
  for(const name of ['click','keydown','input','change']) document.addEventListener(name,capture,true);
}

const text=z.string().min(1).max(2048);
const target=z.union([z.strictObject({css:text}),z.strictObject({testId:text})]);
const value=z.string().max(65536);
const outgoing=z.union([
  z.strictObject({kind:z.enum(['click','press']),target}),
  z.strictObject({kind:z.enum(['type','select']),target,value}),
  z.strictObject({kind:z.literal('type'),target,secret:z.enum(['PASSWORD','PRIVATE_INPUT'])})
]);
// Treat page-controlled dollar expressions as literal text on replay.
const literal=(s:string)=>s.replaceAll('${',()=> '$${');

function outputExists() {return Error('Recording output already exists. Choose a new file.');}

async function publish(output:string,content:string) {
  const temp=join(dirname(output),'.'+basename(output)+'.'+randomUUID()+'.tmp');
  const file=await open(temp,'wx',0o600);
  try {
    try {await file.writeFile(content);} finally {await file.close();}
    // Publish only complete data and never replace a file or symlink created while recording.
    await link(temp,output);
  } catch(error) {
    if ((error as NodeJS.ErrnoException).code==='EEXIST') throw outputExists();
    throw error;
  } finally {
    await unlink(temp).catch(error=>{if(error.code!=='ENOENT') throw error;});
  }
}

export async function recordPage(page:Page,url:string,privateValues=false,browser='chrome') {
  const start=startURL(url);
  const binding='__record_'+randomUUID().replaceAll('-','');
  const steps:Record<string,unknown>[]=[{go:literal(start)}];
  const secrets:string[]=[];
  let previous='', stopped=false, failure:string|undefined, bytes=0;
  await page.exposeBinding(binding,({frame},payload:unknown)=>{
    if (stopped || failure || frame!==page.mainFrame()) return;
    if(payload===null) return; // Acknowledge the final event barrier.
    const parsed=outgoing.safeParse(payload);
    if (!parsed.success) {failure='Unsupported or oversized recording event';return;}
    const event=parsed.data;
    const selector=Object.fromEntries(Object.entries(event.target).map(([k,v])=>[k,literal(v)]));
    const key=event.kind==='type'?JSON.stringify([selector,'secret' in event ? event.secret : null]):'';
    const replace=key!=='' && previous===key;
    if (!replace && steps.length>=10000) {failure='Recording exceeds 10000 steps';return;}
    previous=key;
    const fields:Record<string,string>={...selector};
    if ('secret' in event) {
      if (replace) return;
      const secret=event.secret+'_'+(secrets.length+1);
      secrets.push(secret);
      fields.value='${secret.'+secret+'}';
    } else if ('value' in event) fields.value=literal(event.value);
    else if (event.kind==='press') fields.key='Enter';
    const step={[event.kind]:fields};
    bytes+=Buffer.byteLength(JSON.stringify(step))-(replace?Buffer.byteLength(JSON.stringify(steps[steps.length-1])):0);
    if (bytes>8*1024*1024) {failure='Recording exceeds 8 MiB';return;}
    if (replace) steps[steps.length-1]=step;
    else steps.push(step);
  });
  await page.addInitScript(install,{binding,privateValues});
  try {await page.goto(start,{waitUntil:'domcontentloaded'});}
  catch {throw Error('Could not open recording URL');}
  return {
    async save(output:string) {
      // fill() may resolve while the page's final input binding is still queued.
      // Send a marker over the same channel before closing the event stream.
      if(!stopped&&!page.isClosed()) {
        let timer:ReturnType<typeof setTimeout>|undefined;
        try {
          await Promise.race([
            page.evaluate(name=>(window as unknown as Record<string,(event:null)=>Promise<void>>)[name](null),binding),
            new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error()),3000);})
          ]);
        } catch {
          if(!page.isClosed()) throw Error('Could not finish recording. Wait for navigation to complete and save again.');
        } finally {clearTimeout(timer);}
      }
      stopped=true;
      if (failure) throw Error(failure);
      const project={version:1,scenarios:{recorded:{browser,steps}}};
      await publish(output,stringify(project,{lineWidth:0}));
      return {steps:steps.length,secrets};
    }
  };
}

export async function recordCommand(args:string[]):Promise<number> {
  const {values,positionals}=parseArgs({args,allowPositionals:true,options:{
    output:{type:'string',short:'o'},browser:{type:'string'},executable:{type:'string'},
    help:{type:'boolean',short:'h'},private:{type:'boolean'}
  }});
  if (values.help) {console.log(help);return 0;}
  if (positionals.length!==1 || !values.output) throw Error(help);
  const url=startURL(positionals[0]);
  const output=resolve(values.output);
  const existing=await lstat(output).catch(error=>{if(error.code!=='ENOENT') throw error;});
  if (existing) throw outputExists();
  const controller=new AbortController();
  let session:Awaited<ReturnType<typeof launchBrowser>>|undefined;
  let stop!:()=>void;
  const completion=new Promise<void>(resolve=>{stop=resolve;});
  const interrupt=()=>session ? stop() : controller.abort();
  process.on('SIGINT',interrupt);
  process.on('SIGTERM',interrupt);
  try {
    session=await launchBrowser(values.browser??'chrome',{
      headless:false,executablePath:values.executable
    },controller.signal);
    session.page.on('close',stop);
    console.error(values.private?'All typed values become secret references.':'Ordinary typed values will be saved. Use --private to hide all input.');
    const recording=await recordPage(session.page,url,values.private,values.browser);
    if (process.stdin.isTTY) process.stdin.once('data',stop);
    console.error('Recording. Press Enter or Ctrl+C here, or close the tab to save.');
    await completion;
    const {steps,secrets}=await recording.save(output);
    console.error('Saved '+steps+(steps===1?' step':' steps')+' to '+output);
    if (secrets.length) console.error('Provide environment bindings for replay: '+secrets.map(name=>'--secret '+name).join(' '));
    return 0;
  } finally {
    session?.page.off('close',stop);
    if (process.stdin.isTTY) {
      process.stdin.off('data',stop);
      process.stdin.pause();
    }
    try {await session?.close();}
    finally {
      process.off('SIGINT',interrupt);
      process.off('SIGTERM',interrupt);
    }
  }
}
