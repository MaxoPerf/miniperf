// Read only. Supply both snapshot digests from independent review records.
// Never infer the origin of a child from a local file or a matching name.
import {compareFlowSources} from '@maxoperf/miniperf';

const [file,scenario,previous,snapshot,...extra]=process.argv.slice(2);
if(!file||!scenario||extra.length||![previous,snapshot].every(id=>/^[a-f0-9]{64}$/.test(id)))
  throw Error('Expected project.yaml SCENARIO OLD_SHA256 CORRECTED_SHA256');

const review=compareFlowSources(file,scenario,snapshot);
if(review.previous!==previous)throw Error('The previous snapshot differs from the reviewed digest.');
const {added,removed,changed,sources,files,revision}=review;
if(!added.length||added.length!==removed.length||changed.length)
  throw Error('Expected only child path changes. Review the export separately.');

const moves=added.map(to=>{
  const parts=/^([a-z][a-z0-9+.-]*:\/\/[^/]+\/)(.+)$/i.exec(to);
  if(!parts||!files.some(({path})=>path.startsWith(parts[1])&&!added.includes(path)))
    throw Error('Expected an existing pinned source for each child.');
  // Older exports used a local name or collapsed the second scheme slash.
  const matches=removed.filter(key=>key===parts[2]||key===to.replace('://',':/'));
  if(matches.length!==1)throw Error('Ambiguous child path. Review the export separately.');
  const [from]=matches;
  if(sources.find(s=>s.path===from).before!==sources.find(s=>s.path===to).after)
    throw Error('Child content changed. Review the export separately.');
  return {from,to};
});
if(new Set(moves.map(m=>m.from)).size!==removed.length)
  throw Error('Shared child path. Review the export separately.');
console.log(JSON.stringify({scenario,previous,snapshot,moves,revision},null,2));
