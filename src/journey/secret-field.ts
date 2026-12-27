import {sensitiveField} from './form-fixture.js';
export const secretField='a secret may only be typed into a one-line field, and a password only into a field for one, not into a text that others can read. Write this step yourself if it is meant';

const parts=(value:string):string[]=>(value.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().match(/[\p{L}]+/gu)??[]);
const passwordWord=/^(?:pass|pwd|pin|otp|token|secret|code|key|cvc|cvv|contraseña|senha|has[łl]o|пароль|parola|wachtwoord|kennwort)$|(?:password|passwd|passwort|passcode|passphrase|pwd|pw|token|apikey)$/;
// "Promo code", "Boarding pass number" and "Admin notes" are no fields for a secret, unless the secret has that name.
const publicWord=/^(?:promo|promotion|coupon|voucher|gift|discount|referral|invite|boarding|zip|post|postal|country|area|product|comments?|notes?|reviews?|messages?|search|public|description|bio)$/;
const loginWord=/^(?:users?|username|login|e?mail|name|account|phone|tel|address|id|city|company)$/;

/**
 * Whether `text` (it holds a `${secret.NAME}`) may be typed into a one-line field, by the words of the field and of the sentence.
 * `words` are the name, id, label and placeholder of the field, `hidden` says that it hides what is typed.
 */
export function secretFits(field:{hidden:boolean;words:string},text:string,sentence:string):boolean{
  if(field.hidden)return true;
  const secret=parts(/\$\{secret\.(\w+)\}/.exec(text)?.[1]??''),words=parts(field.words);
  const at=sentence.indexOf(text),end=at+text.length,around=sentence.slice(Math.max(0,at-40),end+30).toLowerCase();
  // A user name or an address may go into any one-line field. Anything else goes where a password or a thing of its name belongs.
  if(secret.some(part=>loginWord.test(part))&&!secret.some(part=>passwordWord.test(part))&&
    !/(?:password|passwort|\bpin|token)\W*(?:is|of|with|to|:)?\W*$/.test(around.slice(0,around.indexOf(text.toLowerCase())))&&!/as (?:the |my )?(?:password|pin|token)/.test(around))return true;
  if(words.some(word=>publicWord.test(word)&&!secret.includes(word)))return false;
  if(words.some(word=>passwordWord.test(word)||word.length>2&&secret.includes(word)))return true;
  if(at<0)return false;
  // The sentence itself names the field: "Type ${secret.first} into the Email field".
  const named=/^["']?\s+(?:in|into|to|as|for)\s+([^,;.$]+)/i.exec(sentence.slice(end))?.[1].split(/\b(?:and|then)\b/i)[0]??'';
  if(parts(named).some(word=>word.length>2&&word!=='field'&&word!=='box'&&word!=='input'&&words.includes(word)))return true;
  // "Log in with ${secret.first} and ${secret.second}": the first one is the user.
  const refs=sentence.match(/\$\{secret\.\w+\}/g)??[];
  return /\b(?:log|sign)\s?in\b/i.test(sentence)&&refs.length===2&&refs[0]===text&&refs[1]!==text&&words.some(word=>loginWord.test(word));
}

export const inventedField='a made-up value never goes into a field for a password, a code or a key. Name a secret for this field in the line';

/** Whether a made-up value may go into a field: its type, its purpose and all words that name it are read, because a selector may say nothing. */
export const takesInvented=(field:{type?:string|null;autocomplete?:string|null;words:readonly (string|null|undefined)[]}):boolean=>
  field.type?.toLowerCase()!=='password'&&!/\b(?:current-password|new-password|one-time-code)\b/i.test(field.autocomplete??'')&&!field.words.some(text=>sensitiveField.test(text??''));
