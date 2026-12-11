import { isAbsolute, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { BindingPreview, FreshPreview } from './provider-binding.js';
import type { HostedPreview } from './provider.js';
export interface ConfirmationText {bindingPrompt:string; runPrompt:string; affirmative:string; createPrompt?:string}
const defaults:ConfirmationText={bindingPrompt:'Apply these reviewed files? [y/N] ',runPrompt:'Start this reviewed hosted run? [y/N] ',affirmative:'y'};
/** Interactive adapter: non-interactive input never authorizes a remote write. */
export function createConsoleConfirmation(text:ConfirmationText=defaults) {
  const ask=async (prompt:string)=>{
    if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
    const rl=createInterface({input:process.stdin,output:process.stdout});
    try {return (await rl.question(prompt)).trim().toLocaleLowerCase()===text.affirmative.toLocaleLowerCase();} finally {rl.close();}
  };
  return {
    async confirmCreate(preview:FreshPreview) {
      process.stdout.write(`${JSON.stringify(preview,null,2)}\n`);
      return {approved:await ask(text.createPrompt ?? 'Create this reviewed test? [y/N] '),digest:preview.digest};
    },
    async confirmBinding(preview:BindingPreview) {
      process.stdout.write(`${JSON.stringify({accountId:preview.hosted.accountId,projectId:preview.hosted.projectId,workspaceId:preview.hosted.workspaceId,testId:preview.hosted.testId,loadProfile:preview.hosted.loadProfile,locationPlan:preview.hosted.locationPlan,privateDatacenterId:preview.hosted.privateDatacenterId,files:preview.files,untouchedRemote:preview.untouchedRemote,cost:preview.hosted.cost,capacity:preview.hosted.capacity,entitlement:preview.hosted.entitlement},null,2)}\n`);
      return {approved:await ask(text.bindingPrompt),digest:preview.digest};
    },
    async confirmRun(preview:HostedPreview) {
      process.stdout.write(`${JSON.stringify(preview,null,2)}\n`);
      const approved=await ask(text.runPrompt);
      const {randomUUID}=await import('node:crypto');
      return {approved,digest:preview.digest,idempotencyKey:randomUUID()};
    },
  };
}

/** Resolve explicit settings for the CLI; calling this performs no network writes. */
export async function provisionerFromSettings(options:{projectDir:string; entrypoint:string; moduleSettings:Record<string,unknown>; env?:NodeJS.ProcessEnv; text?:ConfirmationText}) {
  const env=options.env ?? process.env, settings=options.moduleSettings;
  const read=(key:string):string=>{const value=settings[key]; if(typeof value!=='string' || !value) throw new Error(`Hosted setting ${key} is required`); return value;};
  const assets=settings.assets;
  if(assets !== undefined && (!Array.isArray(assets) || assets.some(x=>typeof x!=='string'))) throw new Error('Hosted assets must be a list of project-relative paths');
  const apiOrigin=typeof settings['api-origin']==='string' ? settings['api-origin'] : env.MAXOPERF_API_URL;
  if(!apiOrigin || !env.MAXOPERF_API_KEY || !env.MAXOPERF_ACCOUNT_ID) throw new Error('Hosted API origin, API key and account ID are required');
  const [{HostedClient},{createBindingProvisioner,createFreshBindingProvisioner}]=await Promise.all([import('./provider.js'),import('./provider-binding.js')]);
  const client=new HostedClient({apiOrigin,apiKey:env.MAXOPERF_API_KEY,accountId:env.MAXOPERF_ACCOUNT_ID});
  const confirmation=createConsoleConfirmation(options.text);
  // The CLI resolves the workload once. The binding manifest uses paths relative to its project.
  const entrypoint = isAbsolute(options.entrypoint) ? relative(options.projectDir,options.entrypoint) : options.entrypoint;
  const base={projectDir:options.projectDir,entrypoint,assets:assets as string[]|undefined};
  const consoleBase = env.MAXOPERF_CONSOLE_URL && new URL(env.MAXOPERF_CONSOLE_URL);
  if (consoleBase && (consoleBase.username || consoleBase.password || consoleBase.search || consoleBase.hash ||
    !(consoleBase.protocol === 'https:' || (consoleBase.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(consoleBase.hostname))))) {
    throw new Error('Console URL must use HTTPS or loopback HTTP without credentials, query or fragment');
  }
  const onStarted = (run:{runId:string}) => {
    const link = consoleBase ? new URL(consoleBase.href.replace(/\/?$/,'/') + 'runs/' + run.runId).href : undefined;
    process.stdout.write(`Started MaxoPerf run ${run.runId}${link ? '\n' + link : ''}\n`);
  };
  if(typeof settings['test-id']==='string' && settings['test-id']) return createBindingProvisioner('maxoperf',{...base,testId:read('test-id'),expectedProjectId:read('project-id'),expectedWorkspaceId:read('workspace-id')},{client,...confirmation,onStarted});
  const profile=settings['load-profile'], location=settings['location-plan'], privateDatacenterId=settings['private-datacenter-id'];
  if(!profile || typeof profile!=='object' || Array.isArray(profile)) throw new Error('Hosted setting load-profile is required for a new test');
  if((!location || typeof location!=='object' || Array.isArray(location)) && typeof privateDatacenterId!=='string') throw new Error('Hosted setting location-plan or private-datacenter-id is required for a new test');
  return createFreshBindingProvisioner('maxoperf',{...base,projectId:read('project-id'),workspaceId:read('workspace-id'),name:read('name'),engineKind:read('engine-kind'),loadProfile:profile as Record<string,unknown>,...(location && typeof location==='object' && !Array.isArray(location) ? {locationPlan:location as Record<string,unknown>} : {}),...(typeof privateDatacenterId==='string' ? {privateDatacenterId} : {})},{client,...confirmation,onStarted,onTestCreated:id=>process.stdout.write(`Created test: ${id}\n`)});
}
