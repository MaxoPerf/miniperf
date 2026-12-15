import {parseArgs,longOption} from '../cli-options.js';
import { hostedAuthorSurfaces, previewHostedIntent, sendHostedIntent, previewHostedDiagnosis, readHostedDiagnosis } from './hosted.js';

export const hostedUsage = `miniperf assistant hosted author --origin HTTPS_ORIGIN --account-id ID --surface SURFACE --session-id UUID (--test-id ID | --project-id ID) --prompt TEXT
miniperf assistant hosted diagnose --origin HTTPS_ORIGIN (--run-id ID | --share-token-env NAME)
Repeat with --send --approve-digest DIGEST to send. Authenticated calls read --token-env NAME (default MAXOPERF_API_KEY).
Author surfaces: ${hostedAuthorSurfaces.join(', ')}\n`;

export async function runHostedCommand(args: string[], out: (text: string) => void, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const [operation, ...argv] = args;
  if (!operation || longOption(operation) === '--help') { out(hostedUsage); return 0; }
  if (operation !== 'author' && operation !== 'diagnose') throw new Error('Unknown hosted operation');
  const keys = ['origin', 'approve-digest', 'token-env', ...(operation === 'author'
    ? ['account-id','surface','session-id','test-id','project-id','prompt'] : ['run-id','share-token-env'])];
  const options = Object.fromEntries(keys.map(key => [key, {type:'string' as const}]));
  // Unknown arguments may contain credentials. Never include their values in diagnostics.
  let values: Record<string, string | boolean | undefined>;
  try {
    const parsed = parseArgs({args:argv, options:{...options, send:{type:'boolean'}}, tokens:true});
    const names = parsed.tokens.flatMap(t => t.kind === 'option' ? [t.name] : []);
    if (names.length !== new Set(names).size) throw new Error();
    values = parsed.values;
  } catch { throw new Error('Invalid or repeated hosted option. See assistant hosted --help.'); }
  const get = (name:string): string => {
    const value = values[name];
    if (typeof value !== 'string' || !value) throw new Error(`Hosted operation requires --${name}`);
    return value;
  };
  if (Boolean(values.send) !== Boolean(values['approve-digest'])) throw new Error('Sending requires --send and the reviewed --approve-digest together');
  const secret = (name:string) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !env[name]) throw new Error('Hosted token environment variable is invalid or unset');
    return env[name]!;
  };
  const emit = (field:string, data:unknown) => out(JSON.stringify({provider:'hosted',apiVersion:'v1',operation,[field]:data})+'\n');
  const origin = get('origin');
  const approval = () => ({approved:true, previewDigest:get('approve-digest'), signal});
  const tokenEnv = typeof values['token-env'] === 'string' ? values['token-env'] : 'MAXOPERF_API_KEY';
  const bearer = () => secret(tokenEnv);
  if (operation === 'author') {
    if (Boolean(values['test-id']) === Boolean(values['project-id'])) throw new Error('Choose exactly one hosted test or project');
    const context = values['test-id'] ? {testId:get('test-id')} : {projectId:get('project-id')};
    const request = {origin,tokenEnv,accountId:get('account-id'),surface:get('surface'),aiSessionId:get('session-id'),text:get('prompt'),context};
    const reviewed = previewHostedIntent(request);
    const credential = env[tokenEnv];
    if (credential && JSON.stringify(reviewed.request).includes(credential)) throw new Error('Hosted preview contains the selected credential');
    emit('preview',reviewed);
    if (values.send) emit('result',await sendHostedIntent(request,{...approval(),accessToken:bearer()}));
  } else {
    if (Boolean(values['run-id']) === Boolean(values['share-token-env'])) throw new Error('Choose exactly one hosted run or share token');
    if (values['share-token-env'] && values['token-env']) throw new Error('Shared diagnosis accepts only a share token');
    const request = values['run-id'] ? {origin,runId:get('run-id'),tokenEnv} : {origin,shareToken:secret(get('share-token-env'))};
    emit('preview',previewHostedDiagnosis(request));
    if (values.send) emit('result',await readHostedDiagnosis(request,{...approval(),accessToken:'runId' in request ? bearer() : undefined}));
  }
  return 0;
}
