// Browser-safe shared syntax. The execution parser also checks native grammar first.
const prose=/^(?:(?:is|are|was|were|has|have|had|does|do|did|can|could|will|would|should|what|which|whether|when|where|how)\b\s+\S|\S+\s+.+\?\s*$)/is;
const declarative=/^\p{L}[\p{L}\p{N}'’ -]*\s(?:is|are|has|have|contains|shows|matches|equals|isn['’]t|aren['’]t)\s+\S/iu;
const syntax=(text:string)=>text.replace(/"(?:[^"\\]|\\.)*"|(?<![\p{L}\p{N}])'(?:[^'\\]|\\.)*'(?![\p{L}\p{N}])/gu,'');
export const hasExpressionSyntax=(text:string)=>/(?:[<>=]|&&|\|\||!\s*=|[{}`]|\$\{|\b[\w.]+\([^)]*\)|\b(?:javascript|data):)/i.test(syntax(text));

function questionText(text:string) {
  return !/^(?:[#.@"']|https?:\/\/)/i.test(text) &&
    !/\b(?:password|secret|token|api[-_ ]?key)\b/i.test(text) &&
    !/[!&|()\]$[]/.test(syntax(text)) && !hasExpressionSyntax(text);
}

export function looksLikeQuestion(text:string):boolean {
  const trimmed=text.trim();
  return (prose.test(trimmed) || declarative.test(trimmed)) && questionText(trimmed);
}

// A mode prefix can disambiguate legacy prose such as "@runtime If ready?:".
export function isExplicitPromptQuestion(text:string):boolean {
  const trimmed=text.trim();
  return /^\S+(?:\s+.+|\?)$/s.test(trimmed) && questionText(trimmed);
}
