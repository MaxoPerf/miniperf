/** The alternate spelling of a grammar key. Values and author-defined names are never converted. */
export function aliasFor(key:string):string {
  if(key==='base-url') return 'baseURL';
  if(key.includes('-')) return key.replace(/-([a-z])/g,(_,letter:string)=>letter.toUpperCase());
  return key.replace(/([a-z0-9])([A-Z])/g,'$1-$2').replace(/([A-Z])([A-Z][a-z])/g,'$1-$2').toLowerCase();
}

// Only grammar-owned key names are safe to return to a remote assistant.
export class YamlKeyConflict extends Error {
  readonly diagnostic;
  constructor(canonical:string, alias:string) {
    super(`Choose either ${canonical} or ${alias}, not both`);
    this.diagnostic = {code:'conflicting_yaml_keys', message:this.message};
  }
}
