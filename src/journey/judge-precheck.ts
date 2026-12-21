import {Ajv2020} from 'ajv/dist/2020.js';
import {Headers} from 'undici';
import {inspect} from './http.js';
import type {JudgeEvidence} from './judge-types.js';

// The deterministic keys that gate a judge. They reuse the request check engine.
export type PrecheckSpec={
  status?:number;
  assert?:Parameters<typeof inspect>[0]['assert'];
  'assert-jsonpath'?:Parameters<typeof inspect>[0]['assert-jsonpath'];
  schema?:object;
};
export type PrecheckResult={ok:true}|{ok:false;code:'deterministic_precheck_failed';reason:string};

const fail=(reason:string):PrecheckResult=>({ok:false,code:'deterministic_precheck_failed',reason});

// Never throws: a judge step must tell a failed precheck from a failed judge.
export function runJudgePrecheck(evidence:JudgeEvidence, {schema,...checks}:PrecheckSpec):PrecheckResult {
  if(evidence.kind==='browser'){
    if(checks['assert-jsonpath'])return fail('judge on a browser step cannot combine with assert-jsonpath');
    if(checks.status!==undefined||checks.assert||schema)return fail('a browser observation has no status, headers or body to precheck');
    return {ok:true};
  }
  try {
    inspect(checks,evidence.status,new Headers(evidence.headers),evidence.body,'https://judge.invalid/',false,{protocol:'Judge precheck'});
    if(schema){
      let body:unknown;
      try { body=JSON.parse(evidence.body); } catch { return fail('expected a JSON response for the schema precheck'); }
      const ajv=new Ajv2020({strict:false}),validate=ajv.compile(schema);
      if(!validate(body))return fail('schema precheck: '+ajv.errorsText(validate.errors));
    }
    return {ok:true};
  } catch(error) {
    return fail(error instanceof Error?error.message:String(error));
  }
}
