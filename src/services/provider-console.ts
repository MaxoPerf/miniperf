import { createInterface } from 'node:readline/promises';
import type { BindingPreview } from './provider-binding.js';
import type { HostedPreview } from './provider.js';
export interface ConfirmationText {bindingPrompt:string; runPrompt:string; affirmative:string}
const defaults:ConfirmationText={bindingPrompt:'Apply these reviewed files? [y/N] ',runPrompt:'Start this reviewed hosted run? [y/N] ',affirmative:'y'};
/** Interactive adapter: non-interactive input never authorizes a remote write. */
export function createConsoleConfirmation(text:ConfirmationText=defaults) {
  const ask=async (prompt:string)=>{
    if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
    const rl=createInterface({input:process.stdin,output:process.stdout});
    try {return (await rl.question(prompt)).trim().toLocaleLowerCase()===text.affirmative.toLocaleLowerCase();} finally {rl.close();}
  };
  return {
    async confirmBinding(preview:BindingPreview) {
      process.stdout.write(`${JSON.stringify({accountId:preview.hosted.accountId,projectId:preview.hosted.projectId,workspaceId:preview.hosted.workspaceId,testId:preview.hosted.testId,files:preview.files,untouchedRemote:preview.untouchedRemote,cost:preview.hosted.cost,capacity:preview.hosted.capacity,entitlement:preview.hosted.entitlement},null,2)}\n`);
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
  const assets=settings.assets ?? [];
  if(!Array.isArray(assets) || assets.some(x=>typeof x!=='string')) throw new Error('Hosted assets must be a list of project-relative paths');
  const apiOrigin=typeof settings['api-origin']==='string' ? settings['api-origin'] : env.MAXOPERF_API_URL;
  if(!apiOrigin || !env.MAXOPERF_API_KEY || !env.MAXOPERF_ACCOUNT_ID) throw new Error('Hosted API origin, API key and account ID are required');
  const [{HostedClient},{createBindingProvisioner}]=await Promise.all([import('./provider.js'),import('./provider-binding.js')]);
  const client=new HostedClient({apiOrigin,apiKey:env.MAXOPERF_API_KEY,accountId:env.MAXOPERF_ACCOUNT_ID});
  const confirmation=createConsoleConfirmation(options.text);
  return createBindingProvisioner('maxoperf',{projectDir:options.projectDir,entrypoint:options.entrypoint,assets:assets as string[],testId:read('test-id'),expectedProjectId:read('project-id'),expectedWorkspaceId:read('workspace-id')},{client,...confirmation});
}
