export const privateName=/password|passwd|passcode|secret|token|authorization|cookie|credential|(?:api|private|access)_?key|session|signature|email|phone|^(?:auth|pwd|key|code)$/i;

export function apiCorrelationKey(value:string):boolean {
  return typeof value==='string'&&/^[A-Za-z_]\w{0,63}$/.test(value)&&!Object.hasOwn(Object.prototype,value)&&
    value!=='prototype'&&value!=='toJSON'&&!privateName.test(value);
}

export function apiCorrelationSegment(value:unknown):value is string|number {
  return typeof value==='string'?apiCorrelationKey(value):
    typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=65535;
}

// Numeric segments always select an array. Accept only canonical spellings so
// the approved path, candidate identity and every engine see the same rule.
export function apiCorrelationPath(value:unknown) {
  if(typeof value!=='string'||value[0]!=='$'||value.length<2)return;
  const segment=/\.([A-Za-z_]\w{0,63})|\[(0|[1-9]\d{0,4})\]/y;
  const parts:(string|number)[]=[];
  segment.lastIndex=1;
  while(segment.lastIndex<value.length){
    const match=segment.exec(value);
    if(!match||parts.length===16)return;
    const key=match[1]??Number(match[2]);
    if(!apiCorrelationSegment(key))return;
    parts.push(key);
  }
  return parts;
}
