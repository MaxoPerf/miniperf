// Which sentences only check something, and which waits prove what a sentence claims.
// Word lists: a sentence they miss is handled as before, so they err on the side of missing.
const act=String.raw`(?:click|tap|type|enter|fill|open|visit|navigate|go|press|add|delete|remove|choose|select|pick|tick|untick|log|sign|submit|send|save|search|book|buy|clique[zr]?|klick[e]?|pulsa|clicca|haz clic)(?!\p{L})`;
const acts=new RegExp(String.raw`(?:^|[\n.;,]|(?<!\p{L})(?:and|then|puis|ensuite|dann|danach|und|luego|después|poi|depois)(?!\p{L}))\s*(?:then\s+)?(?:please\s+)?`+act,'iu');
const asks=/^\s*(?:please\s+)?(?:check (?:that(?! (?:check)?box)|if|whether)|make sure|ensure|confirm that|vérifie[rz]? (?:que|qu['’])|assure[z]?[- ](?:toi|vous) qu|prüfe,? (?:dass|ob)|stelle sicher|comprueba que|verifica (?:que|che)|asegúrate de que|controlla (?:che|se)|assicurati che|verifique (?:que|se)|confira se|controleer (?:of|dat)|sprawdź,? (?:czy|że)|upewnij się|проверь|убедись)(?!\p{L})/iu;

/** A sentence in the form of a check, with no action in it. */
export function isCheckLine(sentence:string){
  return (asks.test(sentence)||/\bshould\b(?!\s+(?:say|read)\s*:)/i.test(sentence))&&!acts.test(sentence);
}

const words=(list:string)=>new RegExp(String.raw`(?<!\p{L})(?:`+list+')','iu');
const negated=/(?<!\p{L})(?:not|never|nicht|pas|non|kein\p{L}*)(?!\p{L})|n['’]t(?!\p{L})/iu;
const cannot=words(String.raw`(?:cannot|can['’]?t|can not|unable to|nobody can|no one can) (?:\p{L}+ )?(?:click|press|submit|tap|use|select|choose|pick)`);
const disabled=words(String.raw`disabled|greyed|grayed|inactive|unavailable|désactivé|grisé|deaktiviert|ausgegraut|desactivad|deshabilitad|disabilitat|desativad|uitgeschakeld|wyłączon|отключ|неактив`);
const enabled=words(String.raw`enabled|clickable|available|(?:can|able to) (?:still )?(?:click|press|submit|tap|choose|pick)|activée?(?!\p{L})|aktiv(?:iert)?(?!\p{L})|activad|habilitad|abilitat|ativad|ingeschakeld|włączon|активн`);
const checked=words(String.raw`checked|ticked|selected|switched on|turned on|coché|angehakt|ausgewählt|markiert|marcad|seleccionad|selezionat|отмечен|выбран`);
const unchecked=words(String.raw`unchecked|unticked|unselected|deselected|switched off|turned off|décoché|abgewählt|desmarcad|deselezionat`);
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

/** Whether a wait is a check of its own: its state is a claim, and the sentence is about that state. */
export function provesState(action:object,sentence:string){
  const wait=(action as {wait?:{css?:unknown;condition?:unknown}}).wait;
  if(typeof wait?.css!=='string'||typeof wait.condition!=='string')return false;
  const state=stateOf(wait.css,wait.condition);
  return !!state&&claimed[state](sentence);
}
