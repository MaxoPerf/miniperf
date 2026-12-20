import {writtenValues} from './variables.js';

/** Run-scoped state shared by the protocol and browser pools of a `load` scenario. */
export class MixedState {
  /** One cookie jar for every user of the run, read and written by request steps of both pools. */
  readonly cookies=new Map<string,string>();
  private readonly values:Record<string,unknown>={};
  /** Publish what this iteration wrote, then adopt what the other pool published. */
  sync(scope:Record<string,unknown>){
    Object.assign(this.values,writtenValues(scope));
    for(const [name,value] of Object.entries(this.values))scope[name]=structuredClone(value);
  }
}
