// The one-file report of a saved run. No script, no address to load and no link made from a run: every
// text that came from a user or a server is escaped, and isolated so it cannot reorder its neighbours.
import {redactEvidenceText} from './evidence.js';
import {formatMeasured,type RunSummary,type StepFailure,type SummaryCriterion} from './journey/failures.js';
import {redactResultText} from './ldjson.js';
import {percentileOf,sampleKinds,type ResultAggregator} from './results.js';
import type {InspectionVerdict} from './schemas/run-verdict.js';
import {num,percent,safe} from './terminal/chart.js';
import {rowOf} from './terminal/views.js';

export interface ReportData {
  /** Name of the results folder, the title when the run has no project name. */
  folder:string;
  aggregate:ResultAggregator; verdict:InspectionVerdict;
  /** Absent when the folder has no summary file, or it cannot be read. */
  summary?:RunSummary;
}

const entities:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const escape=(value:string)=>safe(value).replace(/[&<>"']/g,char=>entities[char]!);
const text=(value:string)=>'<bdi>'+escape(value)+'</bdi>';
/** For text read from samples: the same protection the terminal applies. */
const masked=(value:string)=>redactResultText(redactEvidenceText(safe(value)));
const count=(n:number,one:string)=>num(n)+' '+one+(n===1?'':'s');
const limit=500;

function scrollTable(name:string,head:readonly string[],rows:readonly string[],numeric:number):string {
  const cells=head.map((title,index)=>'<th scope="col"'+(index>=head.length-numeric?' class="n"':'')+'>'+title+'</th>').join('');
  return '<div class="scroll" tabindex="0" role="region" aria-label="'+name+'"><table><thead><tr>'+cells+
    '</tr></thead><tbody>'+rows.slice(0,limit).join('')+'</tbody></table></div>'+
    (rows.length>limit?'<p class="muted">'+num(rows.length-limit)+' more rows are not shown.</p>':'');
}
const numbers=(values:readonly string[])=>values.map(value=>'<td class="n">'+value+'</td>').join('');
const wide=(value:string,kind='')=>'<div class="wide'+(kind&&' '+kind)+'">'+value+'</div>';
/** Long expected values stay behind a click. */
const folded=(value:string)=>value.length>120
  ?'<details><summary>Expected value</summary><bdi><code>'+escape(value)+'</code></bdi></details>'
  :'<bdi><code>'+escape(value)+'</code></bdi>';

function headline({verdict,summary}:ReportData):{word:string;tone:string;reason:string} {
  const criteria=summary?.criteria;
  const steps=summary?.failures?.reduce((sum,failure)=>sum+failure.count,0)??0;
  if(verdict.status==='unavailable')return {word:'Result unknown',tone:'warn',reason:'This folder has no saved verdict'};
  if(verdict.status==='interrupted')return {word:'Stopped',tone:'warn',reason:'Stopped before the run finished'};
  if(verdict.reason==='run_error')return {word:'Failed',tone:'bad',
    reason:steps?count(steps,'step')+' failed':'The run ended with an error'};
  const at='criterion' in verdict?verdict.criterion:undefined;
  const hit=at&&criteria?.find(row=>row.position.rule===at.rule&&row.position.execution===at.execution);
  if(verdict.reason==='criterion_stop')return {word:'Passed',tone:'good',
    reason:hit?'Stopped early by: '+hit.rule:'Stopped early by criterion '+at!.rule};
  if(verdict.reason==='criterion_failed'){
    const failed=criteria?.filter(row=>row.status==='failed').length;
    return {word:'Failed',tone:'bad',reason:!failed?'Criterion '+at!.rule+' failed':
      criteria!.length===1?'The criterion failed':num(failed)+' of '+count(criteria!.length,'criterion').replace(/criterions$/,'criteria')+' failed'};
  }
  const passed={word:'Passed',tone:'good'};
  if(!criteria)return {...passed,reason:'Failure criteria were not saved for this run'};
  if(!criteria.length)return {...passed,reason:'No failure criteria'};
  const total=criteria.length,of=(status:SummaryCriterion['status'])=>criteria.filter(row=>row.status===status).length;
  const ok=of('ok'),empty=of('no data'),notice=of('notice');
  const parts=[ok===total?total===1?'The criterion is ok':'All '+num(total)+' criteria are ok':
    num(ok)+' of '+num(total)+(total===1?' criterion':' criteria')+(ok===1?' is ok':' are ok')];
  if(empty)parts.push(num(empty)+' had no data');
  if(notice)parts.push(count(notice,'notice'));
  if(steps)parts.push(count(steps,'step')+' failed within the limit');
  return {...passed,reason:parts.join(', ')};
}

function facts({aggregate,summary}:ReportData):string {
  const whole=aggregate.snapshot({outcome:'all'});
  const known=!whole.selectionUnavailable;
  const started=summary&&new Date(summary.startedAt);
  const values:[string,string|undefined][]=[
    ['Target',summary?.target===undefined?undefined:text(masked(summary.target))],
    ['Started',started&&Number.isFinite(started.getTime())?started.toISOString().slice(0,19).replace('T',' ')+' UTC':undefined],
    ['Duration',summary&&formatMeasured(summary.durationMs/1000,'s')],
    ['Users',summary?.users===undefined?undefined:num(summary.users)],
    ['Transactions',known?num(whole.count):undefined],
    ['Failed',known&&!whole.unknownVerdicts?num(whole.knownFailures)+(whole.count?' ('+percent(whole.knownFailures,whole.count)+')':''):undefined],
  ];
  return '<dl>'+values.map(([name,value])=>'<div><dt>'+name+'</dt><dd>'+(value??'—')+'</dd></div>').join('')+'</dl>';
}

function criteriaSection(summary:RunSummary|undefined):string {
  if(!summary)return '<p>Failure criteria were not saved for this run.</p>';
  if(!summary.criteria.length)return '<p>This run had no failure criteria.</p>';
  const tone:Partial<Record<SummaryCriterion['status'],string>>={ok:'good',failed:'bad',notice:'muted','not checked':'muted'};
  const rows=[...summary.criteria].sort((a,b)=>Number(b.status==='failed')-Number(a.status==='failed')).map(row=>{
    // A rule without a value is either a monitor rule, which never has one, or a rule that had no data.
    const actual=row.status==='not checked'?'—':row.actual!==null?formatMeasured(row.actual,row.unit):
      row.status==='no data'||row.status==='failed'&&row.unit!=='count'?'no data':'—';
    return '<tr><td class="word '+(tone[row.status]??'')+'">'+(row.status==='failed'?'FAILED':row.status)+'</td><td>'+
      wide('<code>'+text(row.rule)+'</code>')+'</td>'+numbers([actual])+'</tr>';
  });
  return scrollTable('Failure criteria',['Result','Fails when','Actual'],rows,1);
}

function problem(f:StepFailure):string {
  const first='<code>'+text(f.action)+'</code>'+(f.status===undefined?'':' returned '+f.status);
  const cause=f.subject==='status'&&f.expected!==undefined?'expected '+folded(f.expected):
    escape(f.reason)+(f.subject===undefined||f.subject==='status'?'':' at <code>'+text(f.subject)+'</code>')+
    (f.expected===undefined?'':', expected '+folded('"'+f.expected+'"'));
  return first+'<br>'+cause;
}

function failedSection({aggregate,summary}:ReportData):string {
  const failures=summary?.failures;
  if(failures){
    const rows=failures.map(f=>'<tr><th scope="row"><div class="name">'+text(f.step)+'</div></th><td><div class="where"><code>'+
      text(f.file+(f.line===undefined?'':':'+f.line))+'</code></div></td><td>'+wide(problem(f),'problem')+'</td>'+numbers([num(f.count)])+'</tr>');
    return '<h2>Failed steps</h2>'+(rows.length?scrollTable('Failed steps',['Step','Where','Problem','Count'],rows,1):'<p>No failed steps.</p>');
  }
  const codes=new Map<string,number>();
  for(const error of aggregate.snapshot({outcome:'all',fromMs:0}).errors){
    const code=masked(error.code);
    codes.set(code,(codes.get(code)??0)+error.count);
  }
  const rows=[...codes].sort((a,b)=>b[1]-a[1]).map(([code,n])=>
    '<tr><th scope="row"><div class="name">'+text(code)+'</div></th>'+numbers([num(n)])+'</tr>');
  const table=rows.length?scrollTable('Errors',['Code','Count'],rows,1):'<p>No errors.</p>';
  return summary?'<h2>Errors</h2>'+table:
    '<h2>Failed steps</h2><p>Failed steps were not saved for this run.</p>'+(rows.length?table:'');
}

function labelSection(aggregate:ResultAggregator):string {
  const ms=(value:number|null)=>value===null?'—':Math.round(value)+' ms';
  const rows=sampleKinds.flatMap(kind=>{
    // Without a bound only transactions leave out the ramp-up.
    const found=aggregate.groups({sampleKind:kind,outcome:'all',...(kind!=='transaction'&&{fromMs:aggregate.cumulativeStartMs})},
      scope=>scope.label&&scope.label!=='COMBINED'?JSON.stringify(rowOf(scope)):undefined);
    return [...found].map(([key,s])=>({name:masked((JSON.parse(key) as {id:string}).id),s}))
      .sort((a,b)=>a.name.localeCompare(b.name)).map(({name,s})=>
        '<tr><th scope="row"><div class="name">'+text(name)+'</div></th><td class="word">'+kind+'</td>'+numbers(s.selectionUnavailable
          ?['—','—','—','—','—','—']
          :[num(s.count),s.unknownVerdicts?'—':num(s.knownFailures),ms(s.avgRtSeconds===null?null:s.avgRtSeconds*1000),
            ms(percentileOf(s,0.5)),ms(s.p95Ms),ms(s.p99Ms)])+'</tr>');
  });
  return rows.length?scrollTable('Requests and steps',['Name','Type','Count','Failed','Average','p50','p95','p99'],rows,6)
    :'<p>No samples were recorded.</p>';
}

const elapsed=(seconds:number)=>Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
/** The smallest 1, 2 or 5 step at or above the value. */
function ceiling(value:number):number {
  if(value<=0)return 1;
  const unit=10**Math.floor(Math.log10(value));
  return [1,2,5,10].find(step=>step*unit>=value)!*unit;
}

function chartSection(aggregate:ResultAggregator):string {
  const short='<p>Too short for a chart.</p>';
  const {firstMs,latestMs}=aggregate.scopeIndex('transaction');
  if(firstMs===undefined||latestMs===undefined)return short;
  const span=(latestMs-firstMs)/1000,size=Math.max(1,Math.ceil(span/60)),buckets=Math.floor(span/size)+1;
  if(buckets<3)return short;
  const found=aggregate.groups({outcome:'all',fromMs:0},scope=>Math.floor((scope.timestampMs-firstMs)/1000/size));
  const points=Array.from({length:buckets},(_,i)=>{
    const s=found.get(i);
    // The last bucket can cover fewer seconds than the others.
    return {at:i*size,p95:percentileOf(s,0.95),rate:(s?.count??0)/Math.min(size,span+1-i*size)};
  });
  const round=(value:number)=>Math.round(value*100)/100;
  function plot(title:string,kind:'p95'|'rate'):string {
    const values=points.map(point=>point[kind]);
    const highest=Math.max(0,...values.filter((value):value is number=>value!==null));
    const top=ceiling(highest);
    const runs:string[][]=[[]];
    values.forEach((value,i)=>{
      if(value===null)runs.push([]);
      else runs.at(-1)!.push((points[i]!.at/span*100).toFixed(2)+' '+(100-value/top*100).toFixed(2));
    });
    const paths=runs.filter(run=>run.length).map(run=>'<path class="'+kind+'" d="M'+run.join(' L')+(run.length===1?' h0':'')+
      '" vector-effect="non-scaling-stroke"/>').join('');
    return '<figure><figcaption>'+title+'</figcaption><div class="plot"><span class="ymax">'+num(top)+
      '</span><span class="y0">0</span><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="'+title+
      ', highest value '+num(round(highest))+'">'+paths+'</svg><span class="x0">0:00</span><span class="x1">'+elapsed(span)+'</span></div></figure>';
  }
  const rows=points.map(point=>'<tr><th scope="row">'+elapsed(point.at)+'</th>'+
    numbers([point.p95===null?'—':num(point.p95),num(round(point.rate))])+'</tr>');
  return plot('p95 transaction time (ms)','p95')+plot('Transactions per second','rate')+
    '<details><summary>Show the numbers</summary>'+
    scrollTable('The numbers',['Time','p95 (ms)','Transactions per second'],rows,2)+'</details>';
}

// Dark colours are for screens only, so that paper always gets dark text on white.
const style=`*{box-sizing:border-box}
:root{--ink:#14181d;--muted:#59636e;--paper:#fff;--line:#d8dee4;--good:#1a7f37;--bad:#b42318;--warn:#8a5a00;--p95:#0b7285;--rate:#59636e;color-scheme:light}
@media screen and (prefers-color-scheme:dark){:root{--ink:#e6edf3;--muted:#9aa4af;--paper:#0f1317;--line:#2b323a;--good:#4ac26b;--bad:#ff8a7a;--warn:#e3b341;--p95:#5cc8dc;--rate:#9aa4af;color-scheme:dark}}
body{margin:0;padding:2.5rem 1.25rem;background:var(--paper);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
header,main{max-width:60rem;margin-inline:auto}h1{margin:0;font-size:1.75rem;line-height:1.2;overflow-wrap:anywhere}h2{font-size:1.05rem;margin:0 0 .6rem}h1.long{font-size:1.05rem}
p{margin:.2rem 0;overflow-wrap:anywhere}section{margin-top:2.25rem}code{font:.92em ui-monospace,monospace}
.muted{color:var(--muted)}.good{color:var(--good)}.bad{color:var(--bad)}.warn{color:var(--warn)}.verdict{font-weight:700;font-size:1.1rem}
dl{display:flex;flex-wrap:wrap;gap:.75rem 2rem;margin:1.1rem 0 0}dl div{min-width:0}dt{color:var(--muted);font-size:.85rem}dd{margin:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{text-align:left;vertical-align:top;padding:.5rem .75rem .5rem 0;border-bottom:1px solid var(--line);font-weight:400;overflow-wrap:anywhere}
thead th{color:var(--muted);font-size:.85rem;white-space:nowrap}tbody th{font-weight:600}
.name{min-width:8rem}.wide{min-width:11rem}.problem{min-width:14rem}.where{min-width:6rem}
.n{text-align:right;white-space:nowrap;padding-right:0;padding-left:1rem}td.word{white-space:nowrap}td.good,td.bad{font-weight:600}
figure{margin:0 0 1rem}figcaption{color:var(--muted);font-size:.9rem;margin-bottom:.25rem}
.plot{display:grid;grid-template-columns:3rem 1fr auto;grid-template-rows:1fr 1fr auto;column-gap:.4rem;font-size:.8rem;color:var(--muted);line-height:1;font-variant-numeric:tabular-nums}
.plot svg{grid-area:1/2/3/4;width:100%;height:5.5rem;border-block:1px solid var(--line);overflow:visible}
.ymax,.y0{grid-column:1;text-align:right}.y0{grid-row:2;align-self:end}.x0{grid-area:3/2;padding-top:.35rem}.x1{grid-area:3/3;padding-top:.35rem}
path{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}path[d$="h0"]{stroke-width:5}path.p95{stroke:var(--p95)}path.rate{stroke:var(--rate)}
summary{cursor:pointer;color:var(--muted)}:focus-visible{outline:2px solid var(--p95);outline-offset:2px}
@media print{body{padding:0}.scroll{overflow:visible}details::details-content{content-visibility:visible;display:block}.name,.wide,.problem,.where{min-width:0}th,td{padding-right:.5rem}.n{padding-left:.5rem}figure,tr{break-inside:avoid}h2{break-after:avoid}}`;

export function renderReport(data:ReportData):string {
  const {word,tone,reason}=headline(data);
  const name=masked(data.summary?.project||data.folder);
  const section=(title:string,body:string)=>'<section><h2>'+title+'</h2>'+body+'</section>';
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">'+
    '<meta name="viewport" content="width=device-width"><meta name="robots" content="noindex">'+
    '<title>'+escape(word+' - '+name)+'</title><style>'+style+'</style></head><body>'+
    '<header><p class="verdict '+tone+'">'+word+'</p><h1'+(name.length>120?' class="long"':'')+'>'+text(name)+'</h1><p><bdi>'+escape(reason)+'</bdi></p>'+facts(data)+'</header>'+
    '<main>'+section('Failure criteria',criteriaSection(data.summary))+'<section>'+failedSection(data)+'</section>'+
    section('Requests and steps',labelSection(data.aggregate))+section('Over time',chartSection(data.aggregate))+'</main></body></html>\n';
}
