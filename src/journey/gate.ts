import {miniperf} from '../command.js';
// What MiniPerf says when an English line cannot be compiled. The compiler and the command line both use it, so it imports only the Node-only command.ts.
export const keyUse=miniperf+' ai use openai --model NAME --api-key-env OPENAI_API_KEY (or anthropic).';
export const providerKinds=['codex','claude','agy','cursor','local','byo','openai','anthropic','maxoperf'];
export interface OpenLine{scenario:string;path:string;instruction:string;question?:true;/** The line saves a value. */saves?:true}
export interface GateRow{file:string;line?:number;text:string}
const rowName=(row:GateRow)=>row.file+(row.line?':'+row.line:'')+' "'+row.text+'"';
const explicitGuide='https://miniperf.io/library/docs-journey-syntax.html';
/** The one message for English that no provider can compile. `after` replaces the setup commands for callers that load no saved default. */
export function gateMessage(rows:GateRow[],after?:string){
  return [...rows.map(row=>rowName(row)+' needs an AI provider to compile.'),
    ...after?[after]:['Set one up once: '+miniperf+' ai use codex (or claude, cursor, agy), or with a key: '+keyUse,
      'Guide: https://miniperf.io/library/guide-compilation.html','Or write an explicit step: '+explicitGuide]].join('\n');
}
export function needsPageMessage(rows:GateRow[],command?:string){
  return rows.map(row=>rowName(row)+' needs to see the page. '+(command?'Compile it once: '+command:
    'Run again without --no-share-page, or write it as an explicit step: '+explicitGuide)).join('\n');
}
export class ProviderRequired extends Error{
  constructor(readonly lines:OpenLine[],message?:string){
    super(message??lines.map(line=>line.scenario+'.'+line.path+' "'+line.instruction+'" needs an AI provider to compile.').join('\n'));
  }
}
export class NeedsPage extends Error{
  constructor(readonly lines:OpenLine[],message?:string){
    super(message??lines.map(line=>line.scenario+'.'+line.path+' "'+line.instruction+'" needs to see the page.').join('\n'));
  }
}

