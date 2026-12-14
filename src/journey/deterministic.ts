export function deterministic(line:string): unknown[] | undefined {
  const navigation = /^(?:open|visit|go to|navigate to)\s+(https?:\/\/\S+)$/i.exec(line);
  if (navigation) return [{go:navigation[1]}];
  const waiting=/^wait for (?:css )?([#.][a-zA-Z0-9_-]+)(?: to (appear|disappear|be visible|be clickable|be present|be removed))?(?: within ([1-9][0-9]{0,4}(?:ms|s)))?$/i.exec(line);
  if(waiting){
    const conditions:Record<string,string>={appear:'visible',disappear:'notvisible','be visible':'visible','be clickable':'clickable','be present':'present','be removed':'notpresent'};
    return [{wait:{css:waiting[1],condition:conditions[waiting[2]?.toLowerCase()]??'visible',timeout:waiting[3]?.toLowerCase()??'30s'}}];
  }
  const click = /^click\s+(?:css\s+(.+)|([#.][\w-]+))$/i.exec(line);
  if (click) return [{click:{css:click[1] ?? click[2]}}];
  const button = /^click (?:the )?button "([^"]+)"$/i.exec(line);
  if (button) return [{click:{role:'button',name:button[1]}}];
  const type = /^type "([^"]+)" into (?:css )?([#.][\w-]+)$/i.exec(line);
  if (type) return [{type:{css:type[2],value:type[1]}}];
  return undefined;
}
