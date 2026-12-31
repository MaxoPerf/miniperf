// The files that one step needs. This file must load in a browser, so it imports nothing.
const mapping=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

export function uploadFiles(step:Record<string,unknown>) {
  if(step.action!=='upload' && !Object.hasOwn(step,'upload')) return;
  const spec=step.action==='upload'?step:step.upload;
  if(!mapping(spec))throw Error('upload must be a mapping');
  const files=spec.files??[spec.file??spec.path];
  if(!Array.isArray(files)||files.some(file=>typeof file!=='string'||!file||file.includes('${')))
    throw Error('Use literal project file names for uploads');
  return files as string[];
}

/** File names in a sentence, such as "upload avatar.png as my picture". */
export const namedFiles=(line:string)=>[...new Set([...line.match(/(?<![\p{L}\p{N}_./:@-])[\p{L}\p{N}_-][\p{L}\p{N}_./-]*\.[a-z]\w{0,11}(?![\p{L}\p{N}_/@-]|\.[\p{L}\p{N}_])/giu)??[],
  ...[...line.matchAll(/(["'`])((?:(?!\1)[^\n\\]){1,200})\1|[\u201c\u201e]([^\n\u201c\u201d\\]{1,200})[\u201c\u201d]/gu)].map(row=>(row[2]??row[3]).trim()).filter(name=>/^[\p{L}\p{N}_][^:]*\.\w{1,12}$/u.test(name))])];
export const unnamedFile='The line has to name the file with its ending. A name with spaces needs quotes, such as "my photo.png"';
export function sentenceFiles(step:Record<string,unknown>) {
  const line=typeof step.ai==='string'?step.ai:(step.ai as {instruction?:unknown}|null|undefined)?.instruction;
  return typeof line==='string'&&line.length<=2000?namedFiles(line):[];
}

/** The files that a sentence gives to the page. Only one that uploads or attaches does: "example.com" elsewhere is no file. */
export function sentenceUploads(text:unknown):string[] {
  if(typeof text!=='string'||text.length>2000||!/\b(?:upload|attach)(?:s|es|ed|ing)?\b/i.test(text))return [];
  const names=namedFiles(text);
  // "my photo.png" in quotes is one name, and its last word is none.
  return names.filter(name=>!names.some(other=>other.endsWith(' '+name)));
}

export function protoFiles(step:Record<string,unknown>):string[]|undefined {
  if(!Object.hasOwn(step,'grpc'))return;
  const proto=(step.grpc as {proto?:unknown}|null)?.proto;
  const files=Array.isArray(proto)?proto:[proto];
  if(!files.length||files.some(file=>typeof file!=='string'||!file||file.includes('${')))
    throw Error('Use literal project file names for grpc proto');
  return files as string[];
}

/** The names of the files of one step. A name with `${` gives nothing here: the check of the project reports it. */
export function filesOfStep(row:Record<string,unknown>):string[] {
  const read=(files:()=>string[]|undefined)=>{try{return files()??[];}catch{return [];}};
  const each=row['for-each']??row.forEach;
  const data=mapping(each)&&typeof each.file==='string'?[each.file]:[];
  // Actions that the author saved in the sentence may name files that its words do not.
  const saved=mapping(row.ai)?[row.ai.compiled].flat().filter(mapping).flatMap(action=>read(()=>uploadFiles(action))):[];
  return [...new Set([...read(()=>uploadFiles(row)),...saved,...read(()=>mapping(row.request)?uploadFiles(row.request):[]),...read(()=>protoFiles(row)),...data,...sentenceUploads(mapping(row.ai)?row.ai.instruction:row.ai)])]
    .filter(file=>file&&!file.includes('${'));
}
