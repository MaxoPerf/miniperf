/** Keep at most `max` code points, never leaving half of a surrogate pair. */
export function clip(text:string,max:number):string {
  if(text.length<=max)return text;
  let end=0,n=0;
  for(const point of text){if(n===max)break;end+=point.length;n++;}
  return text.slice(0,end);
}
