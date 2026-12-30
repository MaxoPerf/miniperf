import {isPromptQuestion} from './prompt-source.js';
import {readTextCheck} from './line-steps.js';

// Which sentences only check something, and which waits prove what a sentence claims.
// Word lists: a sentence they miss is handled as before, so they err on the side of missing.
const act=String.raw`(?!(?:take|grab|switch|apply)(?!\p{L})[^,;.]*\b(?:should|must)\b)(?:click|tap|hit|push|type|enter|fill|open|take|grab|switch|apply|visit|navigate|go|press|add|delete|remove|choose|select|pick|tick|untick|log|sign|submit|send|save|search|book|reserve|reschedule|resolve|rename|cancel|buy|drag|drop(?!-| ?down)|upload|attach|enable|disable|activate|deactivate|turn (?:on|off)|clique[zr]?|klick[e]?|pulsa|clicca|haz clic)(?!\p{L})`;
const actsPlainly=new RegExp(String.raw`(?:^|[\n.;,]|(?<!\p{L})(?:and|then|so|puis|ensuite|dann|danach|und|luego|después|poi|depois)(?!\p{L}))\s*(?:then\s+)?(?:please\s+)?`+act,'iu');
// "Tester: tick Non-stop" and "Select DL118 -> seat 12C" act. "The page should show the heading: Search results" does not.
const marked=new RegExp(String.raw`(?:->|→)|(?<!(?<!\p{L})(?:be|is|are|says?|reads?|shows?|equals?|contains?|displays?)\s?):\s*(?:please\s+)?`+act,'iu');
const checks=/(?<!\p{L})(?:should|must|check|verify|assert|make sure|ensure|confirm|expect|prüf|stelle sicher|vérifi|assure|comprueb|verific|asegúr|controll|assicur|confira|controleer|sprawd|upewnij|провер|убед)/iu;
const acts={test(sentence:string){
  const at=marked.exec(sentence)?.index;
  // "Non-stop only, you should then see 3 flights": what stands before is to be done.
  return actsPlainly.test(sentence)||/[,;.]\s*[^,;.]*\bshould then\b/i.test(sentence)||at!==undefined&&!checks.test(sentence.slice(0,at));
}};
const asks=/^\s*(?:please\s+)?(?:check (?:that(?! (?:check)?box)|if|whether)|make sure|ensure|confirm that|vérifie[rz]? (?:que|qu['’])|assure[z]?[- ](?:toi|vous) qu|prüfe,? (?:dass|ob)|stelle sicher|comprueba que|verifica (?:que|che)|asegúrate de que|controlla (?:che|se)|assicurati che|verifique (?:que|se)|confira se|controleer (?:of|dat)|sprawdź,? (?:czy|że)|upewnij się|проверь|убедись)(?!\p{L})/iu;

/** A sentence in the form of a check, with no action in it. */
export function isCheckLine(sentence:string){
  return (asks.test(sentence)||/\bshould\b(?!\s+(?:(?:say|read)\s*:|be able(?! to (?:(?:\w+ly|now|then|also|still|always|just|and|even) )*(?:see|find|read|view|review|watch|notice|spot|tell|check|compare))|let|allow))/i.test(sentence))&&!acts.test(sentence);
}

/** "Wait for the results", "Wait until the dialog closes": an order to wait for what it names, no claim that has to be proven.
 *  A pause of a stated time, a line that checks ("verify", "should") and a line that also acts are none of this. */
const waitOrder=/^\W*(?:please\s+)?(?:wait|warte|attends|attendez|espera|aspetta|aguarde)(?!\p{L})[^.;]*?(?<!\p{L})(?:for|until|till|bis|auf|que|hasta|che|até)(?!\p{L})/iu;
export const waitsFor=(sentence:string)=>waitOrder.test(sentence)&&!checks.test(sentence)&&!acts.test(sentence);
/** Whether a wait order names something that has to come up, and nothing that has to go away. */
export const waitsToAppear=(sentence:string)=>/(?<!\p{L})(?:appears?|shows? up|to show|(?:is|are|be|becomes?) (?:visible|shown|displayed))(?!\p{L})/iu.test(sentence)&&
  !/(?<!\p{L})(?:not?|never|no longer|disappears?|hidden|hides?|gone|goes|go away|vanish(?:es)?|closes?|closed|removed|without)(?!\p{L})|n['\u2019]t(?!\p{L})/iu.test(sentence);
/** Whether a selector for something that is not on the page now names a word of the sentence, so the sentence says how to find it. */
export function foundByWords(css:string,sentence:string){
  const line=sentence.toLowerCase();
  const own=css.replace(/\[(?:role|type|name|id|class)[~|^$*]?=|:(?:has-text|text|text-is|is|not)\(|["'\]\[()#.]/g,' ').toLowerCase().match(/[a-z\u00c0-\uffff0-9]{3,}/g)??[];
  return own.some(word=>!['role','status','alert','text','has','button','link','not','the'].includes(word)&&new RegExp('(?<![\\p{L}\\p{N}])'+word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'u').test(line));
}

/** "Can you press Go for me?" has the form of a question and asks for an action. "Can you see the logo?" does not. */
export const asksToAct=(sentence:string)=>
  /^\W*(?:please\s+)?(?:can|could|would|will) you (?!(?:please )?(?:see|find|read|tell|check|confirm|verify|make sure|ensure|spot|show))/i.test(sentence);

/** A plain question or a bare claim, which changes nothing. "We are two and want seats" and "Order 9 has left, ship it" are neither:
 *  there the provider says whether the line acts. */
export function onlyAsks(sentence:string){
  const line=sentence.trim();
  if(!isPromptQuestion(line)||asksToAct(line))return false;
  // "Book 7 still there?" and "Cancel request still pending?" start with a noun. A question mark keeps them from acting.
  if(!/\?\W*$/.test(line)&&(orders(line)||/^\W*(?:please\s+)?(?:clear|dismiss|close)\s/i.test(line)))return false;
  if(/^\W*(?:is|are|was|were|does|did|has)\s/i.test(line))return true;
  return !/[,;]|[.!?]\s+\S|(?<!\p{L})(?:and|then|so|but|und|dann|et|puis|y|luego|e|poi|depois)(?!\p{L})/iu.test(line)&&
    !/^\W*(?:i|we|you|my|our|when|if|as|since|because|now|once|after|before|do|have|please)(?!\p{L})/iu.test(line);
}

// Small amounts are often written as words: "add three mugs", "the total should be nine".
const amounts=[
  // No articles: "check that it has a status" says nothing about a 1.
  'zero|zéro|cero','one|once|single|eins|einmal|uno|jeden','two|couple|pair|twice|zwei|deux|dos|due|dois|duas|dwa|dwie|twee|två|to(?= (?:stk|stykk))',
  'three|drei|trois|tres|três|tre|trzy|drie','four|vier|quatre|cuatro|quattro|quatro|cztery|fire|fyra','five|fünf|cinq|cinco|cinque|pięć|vijf|fem',
  'six|sechs|seis|sei|sześć','seven|sieben|sept|siete|sette|sete|siedem','eight|acht|huit|ocho|otto|oito|osiem',
  'nine|neun|neuf|nueve|nove|dziewięć|negen','ten|zehn|dix|diez|dieci|dez|dziesięć|tien','eleven|elf|onze|undici',
  'twelve|dozen|zwölf|douze|doce|dodici|doze',
].map(list=>new RegExp(String.raw`(?<!\p{L})(?:`+list+String.raw`)(?!\p{L})`,'iu'));
/** Whether the sentence writes this small whole number as a word. */
export const spelled=(sentence:string,value:unknown)=>/^\d{1,2}$/.test(String(value))&&!!amounts[Number(value)]?.test(sentence);

const bare=(word:string)=>word.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
// Endings that make "confirmed" in French, Spanish, Portuguese, Italian and German, and the -a of an order ("Conferma").
const foreign=/(?:é(?:e?s?)|[ai]d[oa]s?|at[oai]|iert|a)$/iu;
/** One letter too many, missing, wrong, or two in the wrong order. */
function oneSlip(a:string,b:string){
  let start=0,end=0;
  while(start<a.length&&a[start]===b[start])start++;
  while(end<Math.min(a.length,b.length)-start&&a.at(-1-end)===b.at(-1-end))end++;
  const x=a.slice(start,a.length-end),y=b.slice(start,b.length-end);
  return x.length<=1&&y.length<=1||x.length===2&&y===x[1]+x[0];
}
/** Whether a sentence writes this word of an API in another language ("confirmée") or with one typing error ("confrimed"). A word that the API knows
 *  itself is meant as it stands. "Delivery" is not "delivered", "expires" is not "expired", and a line that says "not" names no value this way. */
export const sameWord=(sentence:string,value:string,known:(word:string)=>boolean)=>/^[a-z]{6,}$/i.test(value)&&!negated.test(sentence)&&
  (sentence.match(/\p{L}{6,}/gu)??[]).some(word=>{
    const a=bare(word),b=value.toLowerCase();
    if(a.slice(0,3)!==b.slice(0,3)||a!==b&&known(word.toLowerCase()))return false;
    if(a.slice(-2)===b.slice(-2)&&oneSlip(a,b))return true;
    const stem=foreign.test(word.normalize('NFC'))&&/ed$/.test(b)?bare(word.normalize('NFC').replace(foreign,'')):'',own=b.slice(0,-2);
    return stem.length>=5&&stem===own||stem.length>=6&&own.length>=6&&oneSlip(stem,own);
  });
const wellWords=/(?<!\p{L})(?:healthy|up|running|alive|online|gesund|läuft|erreichbar|en bonne santé|en marche|saludable|funciona|funziona|saudável)(?!\p{L})/iu;
/** "Is the backend up?" and "the API is healthy" claim that its health says ok. A line that names a part, such as the database, claims more. */
/** "wait until it is done", "then poll it": the line waits for something that takes its time. */
// "Valid until 2027" and "pending until approved" claim a state: "until" waits only before "it is ...", "the job finishes" or "done".
const noWait=[
  // "Do not wait", "there is no need to poll", "without waiting".
  /(?:(?<!\p{L})(?:not|never|without|no need(?: to)?)|n['’]t)\s+(?:\p{L}+\s+){0,2}?(?:wait|poll|keep)[^,.;:]*/giu,
  // "The poll is closed", "the number of polls", "the wait time".
  /(?<!\p{L})(?:the|a|an|of|no|its|this|that|our|my|each|every)\s+(?:waits?|poll\p{L}*)(?!\p{L})/giu,
  /(?<!\p{L})(?:waits?|polls?)\s+(?:time|period|list|queue|count|interval|is|are|was)(?!\p{L})/giu];
export const waitsOnJob=(sentence:string)=>/(?<!\p{L})(?:waits?|(?<=(?:^|[,;.:]|(?<!\p{L})(?:and|then|that|to|please|kindly|also|now|next|or))\W*)poll(?= (?:(?:it|its|this|that|until|till|for|the|every|again|job|jobs)(?!\p{L})|\/|https?:))|keep (?:on )?(?:checking|asking|reading|polling)|(?:until|till) (?:(?:it|they|he|she|(?:the|its|that|this|my|our)(?: [\p{L}\d-]+){1,3}?) (?:is|are|has|have|gets|becomes|shows|says|reads|turns|reaches|finishes|completes|succeeds|goes|changes)|done|finished|completed?|ready)|(?<=(?:^|[,;.:]|(?<!\p{L})(?:et|puis|ensuite))\W*)attends|attendez|attendre|jusqu['’]à ce qu\p{L}*|wart(?:e|en|et|est)|bis (?:er|sie|es|der|die|das)|(?<!(?<!\p{L})(?:de|en|em|la|una)\s+)esper(?:a|e|ar|en|amos)|hasta que|(?:aspett|attend)(?:a|i|are|ate|iamo)|finché|até que|aguard(?:a|e|ar|em|amos)|\p{L}*czekaj)(?!\p{L})/iu.test(noWait.reduce((left,words)=>left.replace(words,' '),sentence));
/** An API that says "done" where the line says "till it finishes". A wrong word only fails the run, after its limit. */
export const saysFinished=(sentence:string,value:string)=>/^(?:done|completed?|finished|ready|succeeded)$/i.test(value)&&!negated.test(sentence)&&
  /(?<!\p{L})(?:done|complet\p{L}*|finish\p{L}*|ready|termin\p{L}*|fertig|prêt\p{L}*|list[oa]|pront[oa]|gotow\p{L}*)(?!\p{L})/iu.test(sentence);
export const saysHealthy=(sentence:string,value:string)=>/^(?:ok|up|healthy|pass)$/i.test(value)&&wellWords.test(sentence)&&!negated.test(sentence)&&
  content(sentence.replace(wellWords,' ')).every(word=>/^(?:api|backend|server|service|site|app|system|health|endpoint|whether|if|that|der|die|das|le|la|el|il)$/.test(word));

/** The two days that "3/4/2027" can mean, unless the text says which number is the day. "13/4/2027" and "3.4.2027" have one reading. */
export function twoReadings(text:string):[string,string]|undefined{
  if(/(?<!\p{L})(?:(?:day|month)[- ]first|dd?[/-]mm?[/-]y+|mm?[/-]dd?[/-]y+)(?!\p{L})/iu.test(text))return;
  const [,a,,b,year]=/(?<![\d/.-])(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d\d)(?![\d/-])/.exec(text)??[];
  if(!a||!b||!year||Number(a)===Number(b)||Math.max(Number(a),Number(b))>12||!Number(a)||!Number(b))return;
  const day=(month:string,date:string)=>(year.length===2?'20':'')+year+'-'+month.padStart(2,'0')+'-'+date.padStart(2,'0');
  return [day(b,a),day(a,b)];
}
const hourWords='one two three four five six seven eight nine ten eleven twelve'.split(' ');
const clock=new RegExp(String.raw`(?<![\p{L}\d:.])(?:(half|quarter) (past|to) )?(\d{1,2}|${hourWords.join('|')})(?:[:.](\d\d))?(?: o['\u2019]?clock)?\s?(a\.?m\.?|p\.?m\.?|in the (?:morning|afternoon|evening)|at night)(?!\p{L})`,'giu');
/** Whether a sentence states this time of a time field (18:30) with a half of the day: "6:30 pm", "half past six in the evening". */
export const saysTime=(sentence:string,value:string)=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)&&[...sentence.matchAll(clock)].some(row=>{
  const [,part,side,said,minutes,half]=row;
  // "20 past 6 pm" and "ten to nine in the evening" say more than the hour. "From 6 to 9 pm" does not.
  if(/(?<!(?<!\p{L})(?:from|between)\s+)(?<![\p{L}\d:.])(?:five|ten|fifteen|twenty(?:[- ]five)?|minutes?|\d+)\s+(?:past|to|after|before|till|of)\s+$/iu.test(sentence.slice(0,row.index)))return false;
  const hour=/^\d/.test(said)?Number(said):hourWords.indexOf(said.toLowerCase())+1;
  if(hour<1||hour>12||part&&minutes)return false;
  const late=/^(?:p|in the (?:afternoon|evening)|at night)/i.test(half)&&!(/night/i.test(half)&&(hour<6||hour===12));
  const total=(hour%12+(late?12:0))*60+(part?(side.toLowerCase()==='to'?-1:1)*(part.toLowerCase()==='half'?30:15):Number(minutes??0)),day=(total+1440)%1440;
  return value===String(Math.floor(day/60)).padStart(2,'0')+':'+String(day%60).padStart(2,'0');
});

/** "The user count is 25" and "the number of users is 25" say "25 users". "Check user 25" names one user and counts nothing. */
export function saysCount(sentence:string,text:string){
  const [,number,things]=/^(\d+) (\p{L}{3,})$/u.exec(text.trim().toLowerCase())??[],thing=things?.replace(/s$/,'')+'s?';
  return !!number&&!negated.test(sentence)&&new RegExp(String.raw`(?<!\p{L})(?:${thing} (?:count|total)|(?:count|number|amount|total) of (?:all |the )*${thing}|total ${thing})(?: (?:is|are|be|should|must|equals?|shows?|says?|now|exactly))*[ :=]+${number}(?![.,:]?\d|\p{L})(?! (?:of|to|or|and) \d)`,'iu').test(sentence);
}

const words=(list:string)=>new RegExp(String.raw`(?<!\p{L})(?:`+list+')','iu');
export const negated=/(?<!\p{L})(?:not|never|no|none|nothing|neither|nicht|nichts|nie|niemals|kein\p{L}*|pas|non|aucun\p{L}*|jamais|nunca|ning\p{L}n\p{L}*|nada|nessun\p{L}*|niente|without|ohne|sans|senza|sem|sin|n[ãa]o|nenhum\p{L}*|niet|geen|не|нет|ни)(?!\p{L})|n['’]t(?!\p{L})/iu;
const cannot=words(String.raw`(?:cannot|can['’]?t|can not|unable to|nobody can|no one can) (?:\p{L}+ )?(?:click|press|submit|tap|use|select|choose|pick)`);
const disabled=words(String.raw`disabled|greyed|grayed|inactive|unavailable|désactivé|grisé|deaktiviert|ausgegraut|desactivad|deshabilitad|disabilitat|desativad|uitgeschakeld|wyłączon|отключ|неактив`);
const enabled=words(String.raw`enabled|clickable|available|(?:can|able to) (?:still )?(?:click|press|submit|tap|choose|pick)|activée?(?!\p{L})|aktiv(?:iert)?(?!\p{L})|activad|habilitad|abilitat|ativad|ingeschakeld|włączon|активн`);
const checked=words(String.raw`checked|ticked|selected|switched on|turned on|(?:is|are|be|stays?|remains?) on(?!\p{L})|(?:ist|sind|bleibt) an(?!\p{L})|eingeschaltet|encendid|accesa|(?<!dés)activée?(?!\p{L})|(?<!de)aktiviert|(?<!des)activad|(?<!dis)attivat|(?<!des)ativad|ingeschakeld|coché|angehakt|aangevinkt|geselecteerd|zaznaczon|ausgewählt|markiert|marcad|seleccionad|selezionat|отмечен|выбран`);
const unchecked=words(String.raw`unchecked|unticked|unselected|deselected|switched off|turned off|(?:is|are|be|stays?|remains?) off(?!\p{L})|(?:ist|sind|bleibt) aus(?!\p{L})|ausgeschaltet|apagad|spent[aoei]|désactivé|deaktiviert|desactivad|disattivat|desativad|uitgeschakeld|décoché|abgewählt|desmarcad|deselezionat`);
export const gone=words(String.raw`hidden|gone|absent|missing|lacks?(?!\p{L})|fehlt|manque|falta|manca|removed|deleted|invisible|disappear|vanish|no longer|(?:not|n['’]t) (?:be )?(?:visible|shown|displayed|there|present|listed)|(?:not|n['’]t) (?:see|appear|show|exist)|there (?:is|are) no(?!\p{L})|no \p{L}+ (?:is |are )?(?:shown|visible|listed)|caché|masqué|disparu|supprimé|versteckt|verschwunden|entfernt|nicht (?:mehr )?(?:sichtbar|angezeigt|da)|oculto|desapare|eliminad|nascost|sparit|скрыт|исчез|удал`);
const stillThere=words(String.raw`(?:not|n['’]t) (?:be |been )?(?:hidden|gone|removed|deleted|invisible)`);
/** Whether the sentence speaks of something that is no longer there. */
export const saysGone=(sentence:string)=>gone.test(sentence)||negated.test(sentence)||/(?<!\p{L})(?:wait|until|warte|bis|attends|jusqu|espera|hasta|aspetta|finch)/iu.test(sentence);
const either=(sentence:string,yes:RegExp,no:RegExp)=>negated.test(sentence)?no.test(sentence):yes.test(sentence);
// Being shown and being there. A wait for a visible element fails when the element is not visible; a wait for a present one does not.
const shownWords=words(String.raw`visible|shown|displayed|showing|appears?|in view|on screen|sichtbar|angezeigt|visible|affiché|visibile|visível`);
const thereWords=words(String.raw`present|exists?|there|on the page|in the page|in the DOM|found|listed|vorhanden|présent|presente`);
const otherState=(sentence:string)=>[disabled,enabled,checked,unchecked].some(state=>state.test(sentence))||cannot.test(sentence);
const textOpWords={startsWith:words(String.raw`starts?|begins?|beginning`),endsWith:words(String.raw`ends?|ending`),
  matches:words(String.raw`match\p{L}*|pattern|regex|regular expression|looks? like`)};
const claimed={
  visible:(s:string)=>shownWords.test(s)&&!negated.test(s)&&!gone.test(s)&&!otherState(s),
  present:(s:string)=>thereWords.test(s)&&!shownWords.test(s)&&!negated.test(s)&&!gone.test(s)&&!otherState(s),
  disabled:(s:string)=>cannot.test(s)||either(s,disabled,enabled),
  enabled:(s:string)=>!cannot.test(s)&&either(s,enabled,disabled),
  checked:(s:string)=>either(s,checked,unchecked),
  unchecked:(s:string)=>either(s,unchecked,checked),
  hidden:(s:string)=>gone.test(s)&&!stillThere.test(s),
};
type State=keyof typeof claimed;
/** Whether the sentence is about being shown, there, enabled, disabled or gone. */
const statesOnly=(sentence:string)=>[claimed.visible,claimed.present,claimed.disabled,claimed.enabled,claimed.hidden].some(says=>says(sentence));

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

function stateOf(css:string,condition:string,any=false):State|undefined {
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
  return any?condition==='visible'?'visible':'present':undefined;
}

const plain=(text:string)=>text.toLowerCase().replace(/\s+/g,' ').trim();
/** The words a selector looks for, as in p:has-text("at most 120 guests"). */
export const wordsOf=(css:unknown)=>/^([^,]*):(?:has-text|text|text-is)\(\s*(["'])((?:(?!\2)[^\\])+)\2\s*\)$/.exec(String(css))?.[3];
// What the sentence says that something says: "the amount says "$9"". A state proves nothing about it.
const quotes=/(?<!\p{L})(?:says?|said|shows?|reads?|contains?|displays?|equals?|have|has|got|holds?|lists?|is|are|sagt|zeigt|steht|dice|muestra|affiche|indique|mostra|diz)\s*:?\s*(["'\u201c\u201e\u00ab])(.+?)["'\u201c\u201d\u00bb]/giu;
const anyQuoted=/["\u201c\u201e\u00ab]([^"\u201c\u201d\u00bb]+)["\u201c\u201d\u00bb]/gu;
const quotedClaims=(sentence:string)=>[...sentence.matchAll(quotes)].map(row=>plain(row[2]));

const claim=/(?:(?<!\p{L})(?:and|then|et|puis|und|dann|y|luego|e|poi|depois|i|en)\s+|[,.;:]\s*)(?:and\s+|then\s+|please\s+)*(?:check(?! ?(?:out|in|box))|verify|assert|make sure|ensure|confirm(?= that(?!\p{L})| (?:the|it|there)(?!\p{L})[^.;,]*?\s(?:is|are|says?|shows?|reads?|appears?|exists?)(?!\p{L}))|expect|vérifie\p{L}*|(?:über)?prüfe?n?|comprueb\p{L}*|comprobar|verifi[cq]\p{L}*|controll(?:a|are|i)|confirm\p{L}* que|controleer\p{L}*|sprawdź|sprawdzić|проверь)(?!\p{L})/iu;
/** Whether a sentence claims something that has to be checked, on its own or after an action. */
export const claimsSomething=(sentence:string)=>isCheckLine(sentence)||/^\W*(?:verify|assert|check)\s/i.test(sentence)||claim.test(sentence)||result.test(sentence);
const result=/\bshould\b(?!\s+(?:be able(?! to (?:(?:\w+ly|now|then|also|still|always|just|and|even) )*(?:see|find|read|view|review|watch|notice|spot|tell|check|compare))|let|allow|say\s*:|read\s*:))/i;
/** An action that also asks for a check. "Tick the terms and check the newsletter" only acts, so a bare "check" needs its claim. */
export const actsAndClaims=(sentence:string)=>{
  const found=claim.exec(sentence);
  const rest=found?sentence.slice(found.index+found[0].length):'';
  return !!found&&(!/check$/i.test(found[0])||/^(?:\s*:|\s+(?:that|if|whether|it|there|for)(?!\p{L}))/iu.test(rest)||/^[^.;,]*?\s(?:is|are|says?|shows?|reads?|equals?|contains?|appears?|comes|pops|opens?|disappears?|exists?)(?!\p{L})/iu.test(rest))||
    shows.test(sentence)||result.test(sentence)&&acts.test(sentence);
};
// "Click Save and the page says Saved", "click Buy, then you see Thank you".
const shows=/(?:(?<!\p{L})(?:and|then|so that|so|until)\s+|[,;.]\s*)(?:and\s+|then\s+)*(?:it|you|there|(?:the|a|an|my|its)\s[\p{L}\p{N} ]{1,40}?)\s+(?:should|must|says?|shows?|reads?|sees?|displays?|will say|will show|appears?)(?!\p{L})|(?<!\p{L})(?:and|then)\s+(?:then\s+)?see\s+(?!(?:if|whether)\s)\p{L}/iu;
/** "Click Save and check the total" may look at the total, or tick something. */
export const mayClaim=(sentence:string)=>!actsAndClaims(sentence)&&/(?:(?<!\p{L})(?:and|then)\s+|[,;.]\s*)(?:then\s+)?check the \p{L}/iu.test(sentence)&&!/check the [\p{L} ]*(?:box|checkbox|option|radio)(?!\p{L})/iu.test(sentence);
/** "Click Buy" or "Can you press Go?": a sentence in the form of an order. */
export const orders=(sentence:string)=>asksToAct(sentence)||new RegExp(String.raw`^\W*(?:please\s+)?`+act,'iu').test(sentence);

// Words that claim nothing: how a check is asked for, and that something is on the page.
const filler=new Set(('a an the this that these those there is are be on in at of to it its we i you user should must can now still also please check verify assert make sure ensure confirm '+
  'expect see find look page screen site text message label heading title word words visible shown displayed present listed appears appear shows show says say reads read exists exist and '+
  'der die das den dem ein eine ist sind auf seite steht zeigt angezeigt sichtbar prüfe dass ob le la les un une est sont sur que vérifie page affiche affiché visible el los las una es está '+
  'by default currently exactly marked as now euro euros eur dollar dollars usd pounds per '+
  'en página comprueba muestra ve il lo gli è sono pagina che controlla verifica mostra').split(' '));
const tokens=(text:string):string[]=>plain(text).match(/[\p{L}\p{N}]+(?:[.,:'’-][\p{L}\p{N}]+)*/gu)??[];
export const content=(text:string)=>tokens(text).filter(word=>!filler.has(word));

// An element found by words of the sentence shows that the page says them. Two words or more, or quoted ones,
// with every number of the sentence, so that a wait for "guests" does not prove "at most 120 guests".
function saysWords(css:string,condition:string,sentence:string){
  if(condition!=='present'&&condition!=='visible'||negated.test(sentence)||gone.test(sentence))return false;
  const words=plain(wordsOf(css)??''),line=plain(sentence),at=line.indexOf(words);
  if(!words||at<0||/[\p{L}\p{N}]/u.test(line[at-1]??'')||/[\p{L}\p{N}]/u.test(line[at+words.length]??''))return false;
  // Each other word could be the claim: "the cart is empty" is not proven by "the cart".
  return (words.includes(' ')||/["'\u201c\u00ab\u201e]/.test(line[at-1]??''))&&!content(line.slice(0,at)+' '+line.slice(at+words.length)).length;
}

// "0 items saved" and "unable to save" deny what they name, without a "not".
const failed=/(?<!\p{L})(?:unable|cannot|fail\p{L}*|errors?|refus\p{L}*|reject\p{L}*|denied|declined|invalid|incomplete)(?!\p{L})/iu;
// "No errors. Saved." and "Do not close this window. Payment received." deny nothing.
const harmless=(text:string)=>text.replace(/(?<!\p{L})(?:no|without|0|zero) errors?(?: found)?(?!\p{L})/giu,' ').replace(/^\s*(?:please )?(?:do not|don['’]t) (?:close|leave|refresh|reload)(?!\p{L})(?!.*(?<!\p{L})(?:until|till|before|while|unless|when|as|during)(?!\p{L}))/iu,' ');
const denies=(text:string)=>negated.test(text)||/(?<![\p{L}\p{N}.,])(?:0(?![\p{N}.,])|zero(?!\p{L}))/iu.test(text)||failed.test(text);
/** Whether a message of the page says these words: as whole words, and without a denial that they leave out. Compile and every run ask this. */
export function saysMessage(message:string,words:string){
  const text=plain(words).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const said=new RegExp('(?<![\\p{L}\\p{N}]|\\p{N}[.,:])'+text+'(?![\\p{L}\\p{N}]|[.,:]\\p{N})','u');
  return !!text&&message.split('\n').every(part=>{
    if(denies(words))return said.test(plain(part));
    // "Paid. You will not be charged again." says paid. "Something failed. Paid orders stay open." does not.
    const sentences=part.split(/(?<=[.!?])\s+/);
    const at=sentences.findIndex(one=>said.test(plain(one)));
    const all=content(words);
    return at>=0&&!sentences.slice(0,at+1).some(one=>denies(harmless(one)))&&!sentences.slice(at+1).some(one=>failed.test(harmless(one))||
      // "Saved as a draft. It was not saved to your account." says both.
      denies(harmless(one))&&all.every(word=>content(one).includes(word)));
  });
}
type Waited={css?:unknown;condition?:unknown;message?:unknown}|undefined;
/** A wait for a message proves what a wait for a visible element with these words proves. */
const waited=(wait:Waited)=>typeof wait?.message==='string'?{css:':text("'+wait.message+'")',condition:'visible'}:wait;

/** An element that starts with all that the line claims proves it: "7 dates are still free this spring". */
const whole=(own:{how:string;text:string},sentence:string)=>own.how==='startsWith'&&saysWords(':has-text("'+own.text+'")','visible',sentence);
/** Whether an action is a check of its own: it fails when the claim of the sentence is false. */
export function proves(action:object,sentence:string){
  if('assertText' in action||'assertValue' in action)return true;
  const own=readTextCheck(action);
  if(own&&whole(own,sentence))return true;
  if(own)return textOpWords[own.how].test(sentence)&&!negated.test(sentence)&&sentence.includes(own.text);
  const wait=waited((action as {wait?:Waited}).wait);
  if(typeof wait?.css!=='string'||typeof wait.condition!=='string')return false;
  const state=stateOf(wait.css,wait.condition,true),words=plain(wordsOf(wait.css)??'');
  if(!quotedClaims(sentence).every(text=>words.includes(text)))return false;
  // A visible element is there, a present one need not be shown.
  return !!state&&(claimed[state](sentence)||state==='visible'&&claimed.present(sentence))||saysWords(wait.css,wait.condition,sentence);
}

// Words for a kind of element. They name none.
const generic=new Set(('button buttons link links field fields box checkbox radio input option options item items row list menu tab icon switch status state turned switched longer anymore yet '+
  'knopf schaltfläche feld kästchen schalter bouton lien champ case botón enlace campo casilla pulsante bottone casella').split(' '));
/** The words of an element: its name and those in its selector. */
const knownWords=(name:string,css:unknown)=>new Set(content(name+' '+String(css??'').replace(/:(?:is|not)\((?:[^()]|\([^()]*\))*\)$/,' ').replace(/[^\p{L}\p{N}.,:]+/gu,' ').replace(/([a-z])([A-Z])/g,'$1 $2')));
const heldWords=new Set(['selected','chosen','picked','entered','typed','filled','set','value']);
const copula=/(?<![\p{L}\p{N}])(?:is|are|be|was|were|became|becomes?|turned|turns|went|stays?|remains?|says?|shows?|reads?|equals?|contains?|displays?|holds?|lists?|includes?|counts?|totals?|has|have|costs?|ist|sind|steht|zeigt|hat|kostet|est|sont|affiche|es|está|son|muestra|è|sono|mostra)(?![\p{L}\p{N}])|=/giu;
/** The same for an action that a provider chose while it looked at the page. `name` is the name of the element it chose. */
export function provesLine(action:object,sentence:string,name=''){
  if(!proves(action,sentence))return false;
  const {assertText,assertValue}=action as Record<string,{expected?:unknown;css?:unknown}|undefined>,wait=waited((action as {wait?:Waited}).wait);
  const expected=assertText?.expected??assertValue?.expected,line=plain(sentence);
  const textOwn=readTextCheck(action);
  if(textOwn&&whole(textOwn,sentence))return true;
  if(textOwn){
    // The element has to be the one that the sentence speaks of: all the words before "starts with" are in its name or its selector.
    const known=knownWords(name,textOwn.css);
    return content(line.slice(0,line.search(textOpWords[textOwn.how]))).filter(word=>!generic.has(word)).every(word=>known.has(word));
  }
  if(expected!==undefined){
    // Text that is on the page proves nothing about being shown, enabled or there: only a wait fails then. Words that the line writes are the exception.
    if(statesOnly(sentence)&&!line.includes(plain(String(expected))))return false;
    // The expected text may itself say "not found". Around it, a "not" turns the claim over.
    const text=plain(String(expected)),rest=line.split(text).join(' ');
    if(negated.test(rest)||gone.test(rest))return false;
    if(quotedClaims(sentence).some(said=>text.includes(said)||said.includes(text)))return true;
    // "The cart is empty" claims "empty". That the element says "cart" is no proof.
    const verbs=[...line.matchAll(copula)],verb=verbs.findLast(row=>content(line.slice(row.index+row[0].length)).length);
    const said=new Set([...content(text),...content(text.replace(/[^\p{L}\p{N}.,:]+/gu,' '))]);
    // Without a verb every number has to be there: "10kg" as "10kg" or "10 kg", and "K7" only as "K7".
    if(!verb)return [...line.matchAll(/([\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]*)(\d+(?:[.,:]\d+)*)([\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\d]*)/gu)].every(([whole,before,number])=>
      [whole,...before?[]:[number]].some(word=>said.has(word)||knownWords(name,assertText?.css??assertValue?.css).has(word)));
    // "The total is 10 in the cart": where it stands is no claim of its own.
    const claimText=line.slice(verb.index+verb[0].length),place=/\s(?:in|on|at|inside|within)\s(?:the|my|your|this)\s.+$/.exec(claimText);
    // "Unpaid in the paid list" says nothing about an element that reads "paid".
    const before=place?content(claimText.slice(0,place.index)):[];
    if(before.length&&place![0].includes(text)&&!before.some(word=>said.has(word)))return false;
    // What a field holds is what was selected, entered or typed in it.
    const after=content(place&&!place[0].includes(text)?claimText.slice(0,place.index):claimText).filter(word=>!assertValue||!heldWords.has(word));
    const claimed=/^\W*(?:is|are|was|were)\s/.test(line)&&verbs.length===1?after.slice(-1):after;
    // The element may say "3" and be called "items". At least one word has to be in what it says.
    const known=knownWords(name,assertText?.css??assertValue?.css);
    return !claimed.length||claimed.some(word=>said.has(word))&&claimed.every(word=>said.has(word)||known.has(word));
  }
  if(saysWords(String(wait?.css),String(wait?.condition),sentence))return true;
  // "Opened K7" is shown: the text is the claim. That the element which says it now is visible also holds when it says something else.
  const texts=[...sentence.matchAll(anyQuoted)].map(row=>plain(row[1]));
  if(texts.length&&!content(sentence.replace(anyQuoted,' ')).length&&!texts.every(text=>plain(String(wait?.css)).includes(text)))return false;
  // A state is a claim about one element, and the line has to name it, also by its numbers.
  const known=knownWords(name,wait?.css),named=content(sentence);
  const special=named.filter(word=>!generic.has(word)&&![disabled,enabled,checked,unchecked,gone,negated].some(state=>state.test(word)));
  // "The Delete account button" is not "Save account": either all it names is in the element, or all of the element is in the line.
  const own=content(name||(/:(?:has-text|text|text-is)\(\s*["']([^"']+)["']\s*\)/.exec(String(wait?.css))?.[1]??''));
  if(special.length&&!special.every(word=>known.has(word))&&!(own.length&&own.every(word=>named.includes(word)))&&(own.length||!special.some(word=>known.has(word))))return false;
  return (special.length?special:named).some(word=>known.has(word))&&
    [...named.filter(word=>/^\d/.test(word)),...[...sentence.matchAll(/["\u201c\u201e\u00ab]([^"\u201c\u201d\u00bb]+)["\u201c\u201d\u00bb]/gu)].flatMap(row=>content(row[1]))].every(word=>known.has(word));
}

/** The claims of a sentence: "the status is paid and the total is 10" makes two. */
export function claimsOf(sentence:string){
  const masked=sentence.replace(/["\u201c\u201e\u00ab][^"\u201c\u201d\u00bb]*["\u201c\u201d\u00bb]/gu,text=>'"'+'_'.repeat(text.length-2)+'"');
  const claims:string[]=[];
  let start=0,at=0;
  const verb=(from:number,to:number)=>{copula.lastIndex=0;return copula.test(masked.slice(from,to));};
  for(const cut of [...masked.matchAll(/[,;.]\s+|(?<!\p{L})(?:and|und|et|y|e|i|en)(?!\p{L})/giu)]){
    if(at&&verb(start,at)&&verb(at,cut.index)){claims.push(sentence.slice(start,at));start=at;}
    at=cut.index;
  }
  if(at&&verb(start,at)&&verb(at,masked.length)){claims.push(sentence.slice(start,at));start=at;}
  copula.lastIndex=0;
  return [...claims,sentence.slice(start)].map(text=>text.replace(/^[,;.\s]+/,''));
}
/** "Remember what is typed in the receipt email field as EMAIL": a line that keeps a value in a variable claims nothing. */
const storesOnly=(sentence:string)=>/^\W*(?:please\s+)?(?:remember|store|save|keep|note|capture|record|memori[sz]e|read|extract|copy|grab)(?!\p{L})/iu.test(sentence)&&
  /(?<!\p{L})(?:as|into|in|to|under)\s+[`"']?(?:@|\$\{)?[A-Za-z_]\w*\}?[`"']?\s*[.!]?\s*$/iu.test(sentence)&&!claimsSomething(sentence);
/** Whether the checks of a line prove each of its claims. */
// "Ada is not suspended or invited, her status must be Active": the state that is named denies the others.
// Only states of the same kind, so that "the door is not locked, it must be Closed" keeps both claims.
const kinds=['active|inactive|suspended|invited|disabled|enabled|deactivated|banned|blocked|archived|deleted|removed','locked|unlocked','open|closed|resolved',
  'pending|approved|rejected|declined','paid|unpaid|refunded|overdue','shipped|delivered','queued|running|paused|stopped|completed|failed','draft|published',
  'confirmed|unconfirmed','verified|unverified'].map(list=>new RegExp('^(?:'+list+')$','i'));
// The claim is a subject and the denial, nothing more: "the total shows 10 but Ada is not suspended" claims the total too.
const denial=/^\W*(?:(?:please|and|then|also)\s+)*(?:(?:confirm|check|verify|ensure|assert|make sure)\s+(?:that\s+)?)?(?:(?!(?:is|are|was|were|has|have|shows?|says?|reads?|but|and|or|so|while|with|not|must|should)(?![\p{L}\p{N}]))[\p{L}\p{N}#'’.-]+\s+){1,4}?(?:is|are) not (\p{L}+(?:(?: or| nor) \p{L}+)*)\W*$/iu;
const naming=new RegExp(String.raw`^(?:[Ii]t|[Hh]e|[Ss]he|[Tt]hey|(?:[Hh]is|[Hh]er|[Ii]ts|[Tt]heir) (?:status|state)) (?:must|has to|needs to|should) (?:be|read|show|say) ["'\u201c]?(\p{Lu}[\p{L}-]*)\W*$`,'u');
/** The named state of the claim after a denial, when it is of the same kind as every denied one. */
const named=(claim:string,next='')=>{
  const denied=denial.exec(claim)?.[1]?.split(/ n?or /i),state=naming.exec(next)?.[1];
  return denied&&state&&kinds.some(kind=>[state,...denied].every(word=>kind.test(word)))?state:undefined;
};
/** The claims that need a check of their own. A denial before "it must be X" is proved by the check of X. */
const ownClaims=(sentence:string)=>claimsOf(sentence).filter((claim,i,all)=>!named(claim,all[i+1]));
/** The one state that such a line names, such as "Active". */
export const namedState=(sentence:string)=>claimsOf(sentence).map((claim,i,all)=>named(claim,all[i+1])).find(Boolean);
export const provesClaims=(checks:readonly {action:object;name:string}[],sentence:string)=>
  storesOnly(sentence)||ownClaims(sentence).every(claim=>checks.some(({action,name})=>provesLine(action,claim,name)));

// Words of a claim that only say that the result of the line is there.
const appears=new Set('then and confirmation new up there list table row rows entry entries day date time result only here'.split(' '));
// A text that names what was entered and says that something else came of it, or that it is not there yet.
const otherwise=/(?<!\p{L})(?:already|duplicate|exists?|taken|deleted|removed|cancell?ed|saving|loading|sending|pending|waiting|wrong|unknown|missing|expired|sorry|try again|(?:un)?available|reserved|in use|banned|blocked|locked|adding|creating|updating|uploading|processing|invalid|required|must|cannot|can['’]?t)(?!\p{L})|[?…]\s*$|\.{3}\s*$/iu;
const thanks=/(?<!\p{L})(?:thank(?:s|[- ]?you)|confirmation|success|dankes\p{L}*|bestätigung|erfolgsmeldung|remerciement|confirmaci[oó]n|agradecimiento|messaggio di conferma|confirmação|potwierdzeni\p{L}*|(?:it|that) (?:has )?worked)(?!\p{L})/giu;
// What may stand beside the kind of the message. Anything else, such as a number, a name, a "not" or a thing of the page, is a claim of its own.
const saysOnly=new Set(('and then und dann et y e i oraz sprawdź popup pop pops up toast notification banner notice comes came get gets got new short message appears appear shown shows show displayed visible '+
  'dann eine einen meldung nachricht erscheint kommt wird angezeigt puis message notification apparaît apparait affichée affiché que qu une un aparece mensaje aparezca comprueba verifica '+
  'qu\'une qu\'un appare compare messaggio viene mostrato che mensagem aparece uma um komunikat pojawia pojawi się że to de di da of').split(' '));
const things=new Set('page screen site title heading text label word words listed seite página pagina '.trim().split(' '));
const onlyKind=(text:string)=>text.search(thanks)>=0&&!negated.test(text)&&!/["\u201c\u201d\u201e\u00ab\u00bb\d]/.test(text)&&
  tokens(text.replace(thanks,' ')).every(word=>!things.has(word)&&(filler.has(word)||saysOnly.has(word)));
/** "A thank you message pops up", "the confirmation appears": the words name the kind of a good message and nothing else. */
export const namesThanks=onlyKind;
/** The same for the check of a line, when the line claims nothing else before it. */
export function asksForThanks(line:string){
  const part=claimPart(line),before=line.slice(0,line.length-part.length);
  return onlyKind(part)&&before.search(copula)<0&&!claimsSomething(before);
}
const good=/(?<!\p{L})(?:thank\p{L}*|success\p{L}*|confirmed|done|saved|sent|received|added|subscribed|registered|submitted|booked|placed|completed?|welcome|congratulations|great|you(?: are|['’]re) (?:on|in|subscribed|registered|all set|signed up)|danke|vielen dank|erfolgreich|bestätigt|gespeichert|gesendet|erhalten|willkommen|merci|succès|confirmée?|enregistrée?|envoyée?|bienvenue|gracias|éxito|confirmad[oa]|guardad[oa]|enviad[oa]|recibid[oa]|bienvenid[oa]|grazie|successo|confermat[oa]|salvat[oa]|inviat[oa]|ricevut[oa]|obrigad[oa]|sucesso|salv[oa]|dziękujemy|sukces|potwierdzono|zapisano|wysłano)(?!\p{L})/iu;
/** Whether a message can be such a good one: it says something good, and no part of it denies, refuses, or says that the work goes on. */
export const goodNews=(message:string)=>good.test(message)&&message.split(/(?<=[.!?])\s+|\n/).every(one=>!denies(one)&&!refusing.test(one)&&!otherwise.test(one));
const refusing=/(?<!\p{L})(?:cancel|annul|abgebroch|stornier|abgesagt|sold out|out of|ausverkauft|épuisé|agotad|esaurit|sent back|returned|refund|patien|geduld|longer|soon|bald|bientôt|wait|warte|sign in|log in|anmelden|offline|expired|timed out|insufficient|try |fail|refus|reject|invalid|denied|declin|not allowed|error|warn|complain|unable|cannot|could|problem|sorry|oops|abgelehnt|ungültig|fehler|fehlgeschlagen|warnung|leider|erreur|échou|avertiss|rechaz|advertenc|avis(?:o|a)|rifiut|errore|avvis|recus|erro(?!\p{L})|inválid|fout|geweigerd)/iu;
const inRow=/(?:^|[\s>])(?:li|tr|td|th|dd|article)(?=[.#:[]|$)|\[role=["']?(?:row|listitem|cell|gridcell)/;
/** "Move it to 2027-03-25 and make sure the list shows the new day": a text that is new on the page and holds all that the line entered
 *  proves that the result is there, in the words of the page. It proves nothing else, such as a total. */
export function showsEntered(action:object,sentence:string,entered:readonly string[],before:string,days:(text:string)=>readonly string[],name=''){
  const wait=(action as {wait?:Waited}).wait,css=String(wait?.css??'');
  if(!entered.length||wait?.condition!=='visible'&&wait?.condition!=='present'||css.replace(/(["'])(?:(?!\1).)*\1/g,'').includes(',')||css.includes(':not('))return false;
  const texts=[...css.matchAll(/:(?:has-text|text|text-is)\(\s*(["'])((?:(?!\1)[^\\])+)\1\s*\)/g)].map(row=>row[2]),text=plain(texts.join(' ')),old=plain(before);
  const claimed=claimPart(sentence);
  if(!texts.length||denies(text)||denies(name)||otherwise.test(text)||otherwise.test(name)||negated.test(claimed)||gone.test(claimed)||texts.every(one=>old.includes(plain(one))))return false;
  // Whole words: "Ann" is not in "Annual report", and 2 is not in "Total: 25".
  const holds=(whole:string,part:string)=>{const all=' '+tokens(whole).join(' ')+' ',one=tokens(part).join(' ');return !!one&&all.includes(' '+one+' ');};
  if(!entered.every(value=>[text,...(name?[plain(name)]:[])].every(one=>holds(one,value)||days(one).some(day=>day===value))))return false;
  // Any message can repeat one name. A row of a list, or more words than were entered, stand for the result.
  if(!inRow.test(css.replace(/:[\w-]+\((["'])(?:(?!\1).)*\1\)/g,''))&&content(text).filter(word=>!entered.some(value=>tokens(value).includes(word))).length<2)return false;
  const only=/(?<!\p{L})(?:only|sole)(?!\p{L})/iu.test(claimed);
  if(only&&!/:only-(?:child|of-type)/.test(css))return false;
  const said=new Set(content(text)),rest=content(claimed.replace(/(?<!\p{L})the (?:only|sole) \p{L}+/iu,' '));
  return rest.every(word=>said.has(word)||appears.has(word)||entered.some(value=>tokens(value).includes(word)));
}

/** The part of a line that claims something after an action. */
export const claimPart=(sentence:string)=>sentence.slice(Math.min(...[claim,shows,result].map(form=>form.exec(sentence)?.index??Infinity).filter(Number.isFinite),sentence.length)||0)||sentence;
/** Whether a check says more than that some element is there, for a line that also acts. Its text has to stand in the claim, as whole words. */
export const tells=(action:object,sentence:string)=>{
  const own=readTextCheck(action);
  if(own)return textOpWords[own.how].test(sentence)&&sentence.includes(own.text);
  const {assertText,assertValue}=action as Record<string,{expected?:unknown}|undefined>,wait=waited((action as {wait?:Waited}).wait);
  const text=assertText?.expected??assertValue?.expected??wordsOf(wait?.css);
  if(text===undefined)return typeof wait?.css==='string'&&!!stateOf(wait.css,String(wait.condition));
  // "(1)" in "Cart (1)" is the 1 of the line.
  const part=plain(claimPart(sentence)),words=plain(String(text)).replace(/^\((\d+)\)$/,'$1'),at=part.indexOf(words);
  // "The total is 10" is not told by an element that says "total".
  const numbers=(value:string):string[]=>value.match(/\d+(?:[.,:]\d+)*/g)??[];
  // The 2 of "step 2 says Payment" only names what says it.
  const said=(claim:string)=>{
    const verb=[...claim.matchAll(copula)].findLast(row=>content(claim.slice(row.index+row[0].length)).length)?.index??0;
    return claim.slice(0,verb).replace(/(\p{L}+) #?\d+(?:[.,:]\d+)*/gu,(all,word)=>word==='for'||content(word).length?word:all)+claim.slice(verb);
  };
  if(claimsOf(part).some(claim=>claim.includes(words)&&numbers(said(claim)).length>0&&!numbers(said(claim)).some(number=>numbers(words).some(own=>own===number))))return false;
  return at>=0&&!/[\p{L}\p{N}]/u.test(part[at-1]??'')&&!/[\p{L}\p{N}]/u.test(part[at+words.length]??'');
};
