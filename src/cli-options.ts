import {parseArgs as nodeParseArgs, type ParseArgsConfig} from 'node:util';

/** Only use at an option position. Never rewrite a value or forwarded argument. */
export function longOption(arg:string):string {
  return /^-[a-zA-Z][a-zA-Z0-9-]+(?:=|$)/.test(arg) ? '-'+arg : arg;
}

/** Preserve Node's option validation, terminator, token positions and short forms. */
export function parseArgs<const T extends ParseArgsConfig>(config:T) {
  const args=config.args?.slice();
  if(args) for(let i=0;i<args.length;i++){
    const raw=args[i];
    if(raw==='--')break;
    const candidate=longOption(raw);
    if(candidate!==raw && Object.hasOwn(config.options??{},candidate.slice(2).split('=',1)[0]))args[i]=candidate;
  }
  return nodeParseArgs<T>({...config,args});
}
