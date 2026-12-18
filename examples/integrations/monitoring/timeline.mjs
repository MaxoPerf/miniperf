// Merge the two simple numeric CSVs from books.yaml with the Books KPI series.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
const lines=name=>readFileSync(join(process.argv[2]??'books-results',name),'utf8').trim().split(/\r?\n/);
function series(name){
  const [header,...samples]=lines(name);
  const fields=header.split(',');
  return new Map(samples.map(line=>{
    const values=line.split(',');
    return [Math.floor(Number(values[0])),Object.fromEntries(fields.map((key,i)=>[key,values[i]]))];
  }));
}
const host=series('local_monitoring_logs.csv');
const app=series('Graphite_logs_application.csv');
const rows=lines('maxoperf-kpis.ldjson').map(line=>JSON.parse(line)).filter(k=>
  k.label==='Books'&&k.sample_kind==='transaction'&&k.outcome==='all'&&k.count>0);
if(!rows.length)throw Error('Missing Books transaction series');
console.table(rows.map(k=>({
  second:k.timestamp,requests:k.count,meanMs:Math.round(k.sum_rt_ms/k.count),
  delayMs:app.get(k.timestamp)?.['books.delay_ms']||'—',
  cpuPercent:host.get(k.timestamp)?.cpu||'—',loopRatio:host.get(k.timestamp)?.['engine-loop']||'—'
})));
