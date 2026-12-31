// After `basic` or `bearer` only words that cannot be a credential pass. `user:password` in base64 is no word of one letter case,
// a price or a small number. A bearer token can be any text, so only the words that are written about the scheme pass after it.
// Such words and punctuation hide nothing: the word behind them is judged too.
const plainWord=/^(?:\p{Lu}?[\p{Ll}\p{Lo}\p{M}]+|\p{Lu}+)(?:[-'’](?:\p{Lu}?[\p{Ll}\p{Lo}\p{M}]+|\p{Lu}+))*$/u;
const amount=/^[$€£]?\d{1,4}(?:[.,]\d{1,2})?[€£%]?$/;
const schemeWord=/^(?:tokens?|auth|authentication|authorization|scheme|of)$/i;
const linkWord=/^(?:is|user(?:name)?|login|header|credentials?|key|value)$/i;
const bearerThing=/^(?:bonds?|shares?)$/i;
export function loginScheme(text:string){
  for(const found of text.matchAll(/\b(?:bearer|basic)(?=\s)/gi)){
    // `plain` says that an ordinary word may come next: always after Basic, after Bearer only behind a word about the scheme.
    let plain=found[0].toLowerCase()==='basic';
    for(const [next] of text.slice(found.index+found[0].length).matchAll(/\S+/g)){
      const word=next.replace(/^\p{P}+|\p{P}+$/gu,'');
      if(!word)continue;
      if(schemeWord.test(word)||plain&&linkWord.test(word)){plain=true;continue;}
      if(!(plain?amount.test(word)||word.length<=20&&plainWord.test(word):bearerThing.test(word)))return true;
      break;
    }
  }
  return false;
}

/** A JSON web token. */
export const webToken=/\beyJ[\w-]*\.[\w-]*\.[\w-]*/i;
const credentialForm=/\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})|-----BEGIN [\w ]*PRIVATE KEY-----|\beyJ[\w-]*\.[\w-]*\.[\w-]*|https?:\/\/[^\s/]*@|\b(?:password|passwd|passcode|token|authorization|secret|api[-_ ]?key|cookie)\s*[:=]/i;
/** Credential forms that must never appear in a public executable plan. */
export const credentialLiteral={test:(text:string)=>credentialForm.test(text)||/\b(?:bearer|basic)\s+\S+/i.test(text)};
/** The same for text that a person wrote about a page, where "Basic plan" is a name. */
export const textCredential=(text:string)=>credentialForm.test(text)||loginScheme(text);

export const secretMarker='\u0001';

// "Basic shipping" is prose. Bearer or Basic is an auth scheme next to an auth
// or header word, or before a token that does not look like a word.
export function authScheme(text:string){
  if(/\b(?:auth(?:entication|orization)?|headers?)\b\W+(?:\w+\W+){0,2}(?:bearer|basic)\b|\b(?:bearer|basic)\W+(?:\w+\W+){0,2}(?:auth(?:entication|orization)?|headers?)\b/i.test(text))return true;
  return [...text.matchAll(/\b(?:bearer|basic)\s+["']?([^\s"']+)/gi)].some(([,found])=>{
    const token=found.replace(/[.,;:!?)]+$/,'');
    return token.includes(secretMarker)||token.length>=6&&/[\d_+\/=]/.test(token)||token.length>=24||
      (token.match(/[a-z][A-Z]/g)?.length??0)>1||/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);
  });
}

export const keyFormat=/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})/i;
// Userinfo, query and fragment of absolute, network-path and relative URLs. A bare #id is a selector.
const credentialUrl=/:\/\/(?:[^\s/]*@|\S*[?#])|(?:^|[\s"'(=])(?:\/\/[^\s/]*@|[\w.~-]*\/[^\s"']*#\S)|[?#][\w.%\[\]-]+=/;
// A sensitive term inside any key, followed by a value. "secretary" is a word, not a key, and "cookies is shown" says how a thing looks.
const assignment=/(?:(?:password|passwd|passcode|passphrase|pwd|credential|secret(?!ar)|token|authorization|(?:api|private|access)[-_ ]?key|cookie|session[-_ ]?id)[\w-]*|(?<![a-z0-9])(?:sid|otp|pin)(?:[_-][\w-]*)?)(?:["']?\s*[:=]|\s+is\s(?!(?:(?:not|now|still|always|no longer)\s+)*(?:shown|visible|invisible|hidden|there|gone|displayed|present|absent|missing|listed|removed)(?![\w-])))[\s"']*[^\s"'\u0001]/i;

// Typed values and flow arguments are data, so the instruction grammar does not apply to them.
export function literalCredential(value:string){
  // A complete secret reference, with its auth scheme, is not a literal.
  const text=value.trim().replace(/\s+/g,' ')
    .replace(/(?:\b(?:bearer|basic) )?\$\{secret\.[a-z_]\w*\}(?![^\s"',;&])/gi,secretMarker);
  return keyFormat.test(text)||credentialUrl.test(text)||assignment.test(text)||
    /\bbearer\s+[^\s\u0001]/i.test(text)||authScheme(text.replaceAll(secretMarker,''));
}
