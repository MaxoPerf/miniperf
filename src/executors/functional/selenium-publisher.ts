import {randomUUID} from 'node:crypto';
import {fetch} from '../../fetch.js';
import {STATUS_CODES} from 'node:http';

type Operation = 'publish'|'un-publish';
export type PublishAction = {kind:'testData';operation:Operation;entity:string;target:string;passRowIndex:boolean};
const names = ['operation','entity_name','target_name','pass_row_index'] as const;
const invalid = () => new Error('Unsupported Selenium test data orchestration call');

/** Parse the stock literal helper call without evaluating Python or JavaScript. */
export function parsePublishAction(source:unknown):PublishAction {
  if (typeof source !== 'string') throw invalid();
  const match=/^do_testdata_orchestration\s*\(([\s\S]*)\)$/.exec(source.trim());
  if (!match) throw invalid();
  const argument=/\s*(?:([a-z_]+)\s*=\s*)?('(?:\\[\\'"nrt]|[^'\\\r\n])*'|"(?:\\[\\'"nrt]|[^"\\\r\n])*"|True|False)/y;
  const values = new Map<string,string|boolean>();
  const input=match[1].trim();
  let i=0, named=false;
  while (i<input.length) {
    argument.lastIndex=i;
    const token=argument.exec(input);
    if (!token || (!token[1] && named)) throw invalid();
    const name=token[1] ?? names[values.size];
    if (!names.some(n=>n===name) || values.has(name)) throw invalid();
    named ||= !!token[1];
    const value=token[2];
    values.set(name,value==='True' || value==='False' ? value==='True' :
      value.slice(1,-1).replace(/\\([\\'"nrt])/g,(_,ch:string)=>({n:'\n',r:'\r',t:'\t'}[ch] ?? ch)));
    i=argument.lastIndex;
    while (/\s/.test(input[i] ?? '')) i++;
    if (i===input.length) break;
    if (input[i++]!==',') throw invalid();
  }
  const operation=values.get('operation'), entity=values.get('entity_name');
  const target=values.get('target_name') ?? '', passRowIndex=values.get('pass_row_index') ?? false;
  if (operation!=='publish' && operation!=='un-publish') throw new Error('Test data operation must be publish or un-publish');
  if (typeof entity!=='string' || typeof target!=='string' || typeof passRowIndex!=='boolean') throw invalid();
  return {kind:'testData',operation,entity,target,passRowIndex};
}

export class TestDataPublisher {
  private readonly sessions=new Map<string,string>();
  constructor(private readonly configuredUrl:unknown) {}

  async perform(action:PublishAction,rowIndex:unknown) {
    if (typeof this.configuredUrl!=='string' || !this.configuredUrl) throw new Error('Test data orchestration requires settings.master_publish_url');
    let endpoint:URL;
    try { endpoint=new URL(this.configuredUrl); } catch { throw new Error('Invalid test data publish URL'); }
    if (!['https:','http:'].includes(endpoint.protocol)) throw new Error('Invalid test data publish URL');
    if (!action || action.kind!=='testData' || !['publish','un-publish'].includes(action.operation) ||
        typeof action.entity!=='string' || typeof action.target!=='string' || typeof action.passRowIndex!=='boolean') throw invalid();
    if (action.passRowIndex && rowIndex!==null && (typeof rowIndex!=='number' || !Number.isSafeInteger(rowIndex) || rowIndex<0))
      throw new Error('Invalid current iteration for test data orchestration');
    const key=JSON.stringify([action.entity,action.target]);
    if (action.operation==='publish') this.sessions.set(key,randomUUID());
    const sessionId=this.sessions.get(key);
    if (!sessionId) throw new Error('No matching published session for this entity and target');
    const payload={operation:action.operation,entityName:action.entity,sessionId,
      ...(action.target && {targetName:action.target}),...(action.passRowIndex && {rowIndex})};
    let response:Response;
    try {
      response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(30000)});
      await response.body?.cancel();
    } catch { throw new Error('Test data publish request failed'); }
    if (response.status>=400) throw new Error(`Test data publish failed: HTTP ${response.status} ${STATUS_CODES[response.status] ?? ''}`.trim());
  }
}
