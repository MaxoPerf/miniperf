import {z} from 'zod';
import {controlLabel,isControlDestination} from '../journey/control.js';

const unique=(values:string[])=>new Set(values).size===values.length;
const budget=z.int().min(1).max(30);
const modes=z.array(z.enum(['act','assert','decide'])).min(1).max(3).refine(unique);
export const runtimePolicy=z.strictObject({
  origins:z.array(z.string().max(2048).refine(value=>{
    const url=URL.parse(value);
    return url && ['http:','https:'].includes(url.protocol)&&!url.hostname.includes('*')&&url.origin===value;
  })).min(1).max(32).refine(unique),
  modes,maxDecisions:budget,shareEvidence:z.literal(true)
});
export const decisionGrant=runtimePolicy.extend({modes:modes.refine(values=>values.includes('decide'))});
export const grantSummary=decisionGrant.omit({origins:true}).extend({originCount:z.int().min(1).max(32)});

const text=z.string().min(1).max(2000).refine(v=>!!v.trim()&&!v.includes('${'));
const refresh=z.strictObject({
  method:z.enum(['GET','HEAD']),
  url:z.string().max(2048).refine(value=>{
    const url=URL.parse(value);
    return !!url&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.hash;
  })
});
const node=z.strictObject({
  controlVersion:z.literal(1),id:text,question:text,
  path:z.string().max(2000).regex(/^steps\[\d+\](?:\.(?:then|else|steps|do|otherwise|cases\.[A-Za-z_][\w-]*)\[\d+\])*$/),
  evidence:z.enum(['page','http']),kind:z.enum(['if','decide','switch','while','until','waitFor']),
  children:z.array(z.string().max(70)).max(100),
  labels:z.array(z.string().regex(controlLabel)).min(2).max(100).refine(unique).optional(),
  maxAttempts:budget.optional(),timeoutMs:z.int().positive().optional(),intervalMs:z.int().positive().optional(),
  destination:text.refine(isControlDestination).optional(),refresh:refresh.optional()
}).refine(n=>{
  const loop=n.kind==='while'||n.kind==='until',bounded=loop||n.kind==='waitFor';
  if([n.maxAttempts,n.timeoutMs,n.intervalMs].some(v=>!!v!==bounded)||
     !!n.refresh!==(bounded&&n.evidence==='http')||!!n.destination!==(n.kind==='decide')||
     (n.labels&&n.kind!=='switch'&&n.kind!=='decide'))return false;
  const slots=n.children;
  if(loop)return slots.length===1&&['do','steps'].includes(slots[0]);
  if(n.kind==='if')return slots[0]==='then'&&(slots.length===1||slots.length===2&&slots[1]==='else');
  if(n.kind==='switch')return slots.length===n.labels?.length&&slots.every((slot,i)=>slot==='cases.'+n.labels![i]);
  return !slots.length;
});

const controlFields={
  controlVersion:z.literal(1),target:z.enum(['http','browser']),
  driver:z.enum(['miniperf','k6-browser','k6','jmeter','locust','gatling','playwright','selenium']),demand:budget
};
export const controlSummary=z.strictObject({...controlFields,count:z.int().min(1).max(100)});
export const reviewedControls=z.strictObject({
  ...controlFields,capability:z.literal('aiControlV1'),controlSha256:z.string().regex(/^[a-f0-9]{64}$/),
  nodes:z.array(z.strictObject({scenario:text,control:node})).min(1).max(100)
}).refine(c=>
  (c.driver==='miniperf'||(c.target==='browser')===['playwright','selenium','k6-browser'].includes(c.driver))&&
  unique(c.nodes.map(n=>JSON.stringify([n.scenario,n.control.id])))&&
  unique(c.nodes.map(n=>JSON.stringify([n.scenario,n.control.path])))&&
  c.nodes.every(({control})=>control.evidence===(c.target==='http'?'http':'page')&&(control.maxAttempts??1)<=c.demand)
);

export function coversControls(grant:z.infer<typeof decisionGrant>,controls:z.infer<typeof reviewedControls>){
  return grant.maxDecisions>=controls.demand&&!(controls.target==='http'&&grant.modes.includes('act'))&&
    controls.nodes.every(({control})=>!control.refresh||grant.origins.includes(URL.parse(control.refresh.url)?.origin??''));
}

// A version 1.1 decision review always contains the complete grant and inspected tree.
// Earlier readers still consume ordinary version 1.0 files with the original runtime field.
export const decisionFields=z.object({
  decisionGrant,controls:reviewedControls,syncStartRequired:z.boolean(),
  count:z.int().positive(),browsers:z.array(z.string()),runtime:z.never().optional(),
  secretRefs:z.never().optional(),resourceSha256:z.never().optional(),
  publicEnv:z.unknown().optional(),tunnelRefs:z.unknown().optional()
}).refine(r=>coversControls(r.decisionGrant,r.controls)&&r.syncStartRequired===(r.count>1)&&
  (r.controls.target==='browser')===!!r.browsers.length&&
  (r.controls.target==='browser'||r.controls.driver==='miniperf'||(!r.tunnelRefs&&!r.publicEnv)));
