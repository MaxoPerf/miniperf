import {parseRequests} from './http-requests.js';
import {queryCsv,queryTarget} from './query-csv.js';
import {requestLeaves} from './transaction-requests.js';
import {mapping} from '../../plan.js';

type Fields=Record<string,unknown>;

function rejectReferences(value:Fields){
  if(JSON.stringify(value).includes('${csv.'))
    throw Error('k6 CSV references require data-sources and whole request URL query values');
}

export function k6Requests(scenario:Fields){
  const requests=parseRequests(scenario);
  rejectReferences(scenario);
  return requests;
}

// Keep CSV data strictly separate from executable syntax, including quotes,
// newlines and source-map comments. Only the k6 stdin pipe receives this code.
function data(value:unknown){
  return "JSON.parse(encoding.b64decode('"+Buffer.from(JSON.stringify(value)).toString('base64')+"','std','s'))";
}

export async function k6CsvScript(scenario:Fields,project:string,vus:number,iterations:number){
  const {'data-sources':source,'data-offset':offset,...plain}=scenario;
  rejectReferences({...plain,requests:undefined});
  const requests=parseRequests(plain);
  // Inspect authored values too. URL resolution can silently encode braces
  // in paths, and an explicit request header can hide a default placeholder.
  for(const item of requestLeaves(plain.requests as unknown[],'k6',true)){
    const request=typeof item==='string'?{url:item}:mapping(item,'k6 request');
    rejectReferences({...request,url:undefined});
    queryTarget(request.url as string,new Set(),'k6');
  }
  for(const request of requests){
    const target=new URL(request.url);
    if(!request.label.trim()||target.username||target.password||request.url.includes('#'))
      throw Error('k6 CSV requires nonempty labels and URLs without credentials or fragments');
  }
  const csv=await queryCsv({'data-sources':source,'data-offset':offset},requests.map(r=>r.url),project,'k6');
  if(!csv)throw Error('k6 CSV requires data-sources');
  return `import http from 'k6/http';
import exec from 'k6/execution';
import encoding from 'k6/encoding';
import {SharedArray} from 'k6/data';
export const options = {vus:${vus},iterations:${iterations},thresholds:{iterations:['count==${iterations}']}};
const requests = ${data(requests)};
const columns = new Map(${data(csv.columns)}.map((name,i)=>[name,i]));
const rows = new SharedArray('csv',()=>${data(csv.rows)});
export default function(){
  const row = rows[(exec.scenario.iterationInTest % rows.length + ${csv.offset%csv.rows.length}) % rows.length];
  for (const request of requests) {
    const url = request.url.replace(/[$][{]csv[.]([A-Za-z_][A-Za-z0-9_]*)[}]/g,
      (_,name)=>encodeURIComponent(row[columns.get(name)]));
    http.request(request.method,url,request.body ?? null,{headers:request.headers,tags:{name:request.label}});
  }
}
`;
}
