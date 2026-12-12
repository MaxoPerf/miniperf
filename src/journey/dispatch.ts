import {readFileSync,statSync} from 'node:fs';
import {parseAllDocuments} from 'yaml';

type Row = Record<string,unknown>;
const mapping=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);

/** Inspect explicit files only. A workload's numeric execution.steps is a pacing option. */
export function isJourneyFile(path:string):boolean{
  if(!/\.(?:ya?ml|json)$/i.test(path)||/^https?:/i.test(path))return false;
  try {
    if(!statSync(path).isFile())return false;
    return parseAllDocuments(readFileSync(path,'utf8'),{prettyErrors:false}).some(doc=>{
      const root:unknown=doc.toJS({maxAliasCount:50});
      return isJourneyDocument(root);
    });
  } catch {
    // The configuration reader owns file and syntax diagnostics.
    return false;
  }
}

export function isJourneyDocument(root:unknown):boolean{
  return mapping(root)&&Object.hasOwn(root,'version')&&mapping(root.scenarios)&&
    Object.values(root.scenarios).some(s=>mapping(s)&&Object.hasOwn(s,'steps'));
}
