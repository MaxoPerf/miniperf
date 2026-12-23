import {isPromptQuestion} from './prompt-source.js';

// Which sentences only check something, and which waits prove what a sentence claims.
// Word lists: a sentence they miss is handled as before, so they err on the side of missing.
const act=String.raw`(?:click|tap|type|enter|fill|open|visit|navigate|go|press|add|delete|remove|choose|select|pick|tick|untick|log|sign|submit|send|save|search|book|buy|clique[zr]?|klick[e]?|pulsa|clicca|haz clic)(?!\p{L})`;
const acts=new RegExp(String.raw`(?:^|[\n.;,]|(?<!\p{L})(?:and|then|puis|ensuite|dann|danach|und|luego|después|poi|depois)(?!\p{L}))\s*(?:then\s+)?(?:please\s+)?`+act,'iu');
const asks=/^\s*(?:please\s+)?(?:check (?:that(?! (?:check)?box)|if|whether)|make sure|ensure|confirm that|vérifie[rz]? (?:que|qu['’])|assure[z]?[- ](?:toi|vous) qu|prüfe,? (?:dass|ob)|stelle sicher|comprueba que|verifica (?:que|che)|asegúrate de que|controlla (?:che|se)|assicurati che|verifique (?:que|se)|confira se|controleer (?:of|dat)|sprawdź,? (?:czy|że)|upewnij się|проверь|убедись)(?!\p{L})/iu;

/** A sentence in the form of a check, with no action in it. */
export function isCheckLine(sentence:string){
  return (asks.test(sentence)||/\bshould\b(?!\s+(?:say|read)\s*:)/i.test(sentence))&&!acts.test(sentence);
}

/** "Can you press Go for me?" has the form of a question and asks for an action. "Can you see the logo?" does not. */
export const asksToAct=(sentence:string)=>
  /^\W*(?:please\s+)?(?:can|could|would|will) you (?!(?:please )?(?:see|find|read|tell|check|confirm|verify|make sure|ensure|spot|show))/i.test(sentence);

/** A plain question or a bare claim, which changes nothing. "We are two and want seats" and "Order 9 has left, ship it" are neither:
 *  there the provider says whether the line acts. */
export function onlyAsks(sentence:string){
  const line=sentence.trim();
  if(!isPromptQuestion(line)||asksToAct(line))return false;
  if(/^\W*(?:is|are|was|were|does|did|has)\s/i.test(line))return true;
  return !/[,;]|[.!?]\s+\S|(?<!\p{L})(?:and|then|so|but|und|dann|et|puis|y|luego|e|poi|depois)(?!\p{L})/iu.test(line)&&
    !/^\W*(?:i|we|you|my|our|when|if|as|since|because|now|once|after|before|do|have|please)(?!\p{L})/iu.test(line);
}

// Small amounts are often written as words: "add three mugs", "the total should be nine".
const amounts=[
  // No articles: "check that it has a status" says nothing about a 1.
  'zero|zéro|cero','one|once|single|eins|einmal|uno|jeden','two|couple|pair|twice|zwei|deux|dos|due|dois|duas|dwa|dwie',
  'three|drei|trois|tres|três|tre|trzy','four|vier|quatre|cuatro|quattro|quatro|cztery','five|fünf|cinq|cinco|cinque|pięć',
  'six|sechs|seis|sei|sześć','seven|sieben|sept|siete|sette|sete|siedem','eight|acht|huit|ocho|otto|oito|osiem',
  'nine|neun|neuf|nueve|nove|dziewięć','ten|zehn|dix|diez|dieci|dez|dziesięć','eleven|elf|onze|undici',
  'twelve|dozen|zwölf|douze|doce|dodici|doze',
].map(list=>new RegExp(String.raw`(?<!\p{L})(?:`+list+String.raw`)(?!\p{L})`,'iu'));
/** Whether the sentence writes this small whole number as a word. */
export const spelled=(sentence:string,value:unknown)=>/^\d{1,2}$/.test(String(value))&&!!amounts[Number(value)]?.test(sentence);

const words=(list:string)=>new RegExp(String.raw`(?<!\p{L})(?:`+list+')','iu');
const negated=/(?<!\p{L})(?:not|never|no|none|nothing|neither|nicht|nichts|nie|niemals|kein\p{L}*|pas|non|aucun\p{L}*|jamais|nunca|ning\p{L}n\p{L}*|nada|nessun\p{L}*|niente|n[ãa]o|nenhum\p{L}*|niet|geen|не|нет|ни)(?!\p{L})|n['’]t(?!\p{L})/iu;
const cannot=words(String.raw`(?:cannot|can['’]?t|can not|unable to|nobody can|no one can) (?:\p{L}+ )?(?:click|press|submit|tap|use|select|choose|pick)`);
const disabled=words(String.raw`disabled|greyed|grayed|inactive|unavailable|désactivé|grisé|deaktiviert|ausgegraut|desactivad|deshabilitad|disabilitat|desativad|uitgeschakeld|wyłączon|отключ|неактив`);
const enabled=words(String.raw`enabled|clickable|available|(?:can|able to) (?:still )?(?:click|press|submit|tap|choose|pick)|activée?(?!\p{L})|aktiv(?:iert)?(?!\p{L})|activad|habilitad|abilitat|ativad|ingeschakeld|włączon|активн`);
const checked=words(String.raw`checked|ticked|selected|switched on|turned on|(?:is|are|be|stays?|remains?) on(?!\p{L})|(?:ist|sind|bleibt) an(?!\p{L})|eingeschaltet|encendid|accesa|coché|angehakt|ausgewählt|markiert|marcad|seleccionad|selezionat|отмечен|выбран`);
const unchecked=words(String.raw`unchecked|unticked|unselected|deselected|switched off|turned off|(?:is|are|be|stays?|remains?) off(?!\p{L})|(?:ist|sind|bleibt) aus(?!\p{L})|ausgeschaltet|apagad|spent[aoei]|décoché|abgewählt|desmarcad|deselezionat`);
const gone=words(String.raw`hidden|gone|removed|deleted|invisible|disappear|vanish|no longer|(?:not|n['’]t) (?:be )?(?:visible|shown|displayed|there|present|listed)|(?:not|n['’]t) (?:see|appear|show|exist)|there (?:is|are) no(?!\p{L})|no \p{L}+ (?:is |are )?(?:shown|visible|listed)|caché|masqué|disparu|supprimé|versteckt|verschwunden|entfernt|nicht (?:mehr )?(?:sichtbar|angezeigt|da)|oculto|desapare|eliminad|nascost|sparit|скрыт|исчез|удал`);
const stillThere=words(String.raw`(?:not|n['’]t) (?:be |been )?(?:hidden|gone|removed|deleted|invisible)`);
const either=(sentence:string,yes:RegExp,no:RegExp)=>negated.test(sentence)?no.test(sentence):yes.test(sentence);
const claimed={
  disabled:(s:string)=>cannot.test(s)||either(s,disabled,enabled),
  enabled:(s:string)=>!cannot.test(s)&&either(s,enabled,disabled),
  checked:(s:string)=>either(s,checked,unchecked),
  unchecked:(s:string)=>either(s,unchecked,checked),
  hidden:(s:string)=>gone.test(s)&&!stillThere.test(s),
};
type State=keyof typeof claimed;

// A state is written as CSS with the existing wait conditions, so every reader of a lock replays it.
const suffix={
  disabled:':is(:disabled,[aria-disabled="true"])',
  enabled:':is(button,input,select,textarea,option,[role]):not(:disabled,[aria-disabled="true"])',
  checked:':is(:checked,[aria-checked="true"])',
  unchecked:':is([type=checkbox],[type=radio],[aria-checked]):not(:checked,[aria-checked="true"])',
};

/** The wait a provider asked for by the name of a state, in the form a lock holds. */
export function stateWait(condition:unknown,css:string){
  if(condition==='hidden')return {css,condition:'notvisible'};
  if(condition==='detached')return {css,condition:'notpresent'};
  if(typeof condition!=='string'||!Object.hasOwn(suffix,condition))return;
  return {css:(css.includes(',')?':is('+css+')':css)+suffix[condition as keyof typeof suffix],condition:'present'};
}

function stateOf(css:string,condition:string):State|undefined {
  if(condition==='notvisible'||condition==='notpresent')return 'hidden';
  if(condition!=='present'&&condition!=='visible')return;
  // A comma outside brackets would let another element answer for the one with the state.
  let outside=css,shorter:string;
  do{shorter=outside;outside=outside.replace(/\([^()]*\)|\[[^[\]]*\]/g,'');}while(outside!==shorter);
  if(outside.includes(','))return;
  const written=Object.entries(suffix).find(([,end])=>css.endsWith(end));
  if(written)return written[0] as State;
  if(/:not\((?::disabled|\[disabled\])\)$|:enabled$/.test(css))return 'enabled';
  if(/:not\(:checked\)$|\[aria-checked=["']?false["']?\]$/.test(css))return 'unchecked';
  if(/(?::disabled|\[disabled\]|\[aria-disabled=["']?true["']?\])$/.test(css))return 'disabled';
  if(/(?::checked|\[aria-checked=["']?true["']?\])$/.test(css))return 'checked';
}

const plain=(text:string)=>text.toLowerCase().replace(/\s+/g,' ').trim();
/** The words a selector looks for, as in p:has-text("at most 120 guests"). */
export const wordsOf=(css:unknown)=>/^([^,]*):(?:has-text|text|text-is)\(\s*(["'])((?:(?!\2)[^\\])+)\2\s*\)$/.exec(String(css))?.[3];
// What the sentence says that something says: "the amount says "$9"". A state proves nothing about it.
const quotes=/(?<!\p{L})(?:says?|said|shows?|reads?|contains?|displays?|equals?|is|are|sagt|zeigt|steht|dice|muestra|affiche|indique|mostra|diz)\s*:?\s*(["'\u201c\u201e\u00ab])(.+?)["'\u201c\u201d\u00bb]/giu;
const quotedClaims=(sentence:string)=>[...sentence.matchAll(quotes)].map(row=>plain(row[2]));

const claim=/(?<!\p{L})(?:and|then|et|puis|und|dann|y|luego|e|poi|depois|i|en)\s+(?:then\s+|please\s+)?(?:check(?! ?(?:out|in|box))|verify|assert|make sure|ensure|confirm that|expect|vérifie\p{L}*|prüfe?|überprüfe?|comprueba|verifica|controlla|confirme que|verifique|controleer|sprawdź|проверь)(?!\p{L})/iu;
/** Whether a sentence claims something that has to be checked, on its own or after an action. */
export const claimsSomething=(sentence:string)=>isCheckLine(sentence)||/^\W*(?:verify|assert|check)\s/i.test(sentence)||claim.test(sentence);

// An element found by words of the sentence shows that the page says them. Two words or more, or quoted ones,
// with every number of the sentence, so that a wait for "guests" does not prove "at most 120 guests".
function saysWords(css:string,condition:string,sentence:string){
  if(condition!=='present'&&condition!=='visible'||negated.test(sentence)||gone.test(sentence))return false;
  const words=plain(wordsOf(css)??''),line=plain(sentence),at=line.indexOf(words);
  if(!words||at<0||/[\p{L}\p{N}]/u.test(line[at-1]??'')||/[\p{L}\p{N}]/u.test(line[at+words.length]??''))return false;
  return (words.includes(' ')||/["'\u201c\u00ab\u201e]/.test(line[at-1]??''))&&
    (line.match(/\d+(?:[.,:]\d+)*/g)??[]).every(number=>words.includes(number));
}

/** Whether an action is a check of its own: it fails when the claim of the sentence is false. */
export function proves(action:object,sentence:string){
  if('assertText' in action||'assertValue' in action)return true;
  const wait=(action as {wait?:{css?:unknown;condition?:unknown}}).wait;
  if(typeof wait?.css!=='string'||typeof wait.condition!=='string')return false;
  const state=stateOf(wait.css,wait.condition),words=plain(wordsOf(wait.css)??'');
  if(!quotedClaims(sentence).every(text=>words.includes(text)))return false;
  return !!state&&claimed[state](sentence)||saysWords(wait.css,wait.condition,sentence);
}
