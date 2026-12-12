import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

// Use only the tracked labels in diagnostics. Never emit or evaluate PR text.
function rows(source){
  return source.replace(/<!--[\s\S]*?-->/g,'').split(/\r?\n/)
    .filter(line=>line.startsWith('|')).map(line=>line.split('|').slice(1,-1).map(s=>s.trim()));
}
export function incomplete(template,body){
  const labels=rows(template).filter(row=>row.length===3&&!row[1]&&!row[2]).map(row=>row[0]);
  if(!labels.length)throw Error('Missing feature parity table in the PR template');
  const actual=rows(body);
  return labels.filter(label=>{
    const matches=actual.filter(row=>row[0]===label);
    if(matches.length!==1)return true;
    const [,state,evidence]=matches[0];
    return !/^(changed|verified unchanged|out of scope)$/i.test(state)||
      !evidence||/^(?:[-–—]+|todo|tbd|pending|n\/?a|none)$/i.test(evidence);
  });
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const event=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
  const missing=incomplete(readFileSync('.github/pull_request_template.md','utf8'),event.pull_request.body??'');
  if(missing.length){
    console.error('Complete the PR parity table with test evidence or a reason for each exception. See CONTRIBUTING.md.');
    for(const label of missing)console.error('- '+label);
    process.exitCode=1;
  }
}
