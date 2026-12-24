import {readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {replayFormats} from '../dist/executors/import-snapshot.js';

const start='<!-- report inventory -->',end='<!-- end report inventory -->';
export function table(){
  const {producers}=replayFormats();
  const code=items=>items.map(item=>'`'+item+'`').join(', ');
  return [
    start,
    '### Find the report for your executor',
    '',
    'Check the report content as well as the filename. Functional and remote adapters often use temporary files. Save a copy at the producer before cleanup or generate an independent report. A listed reader can recover only what the file records.',
    '',
    'Run `miniperf inspect --formats --json` and look under `producers` for the same mapping and compatible module class names. SDK and MCP clients can read `replayFormats().producers` and `miniperf://capabilities` respectively.',
    '',
    '| Executor or source | Report or input | Choose a matching `dataFormat` | What to check |',
    '| --- | --- | --- | --- |',
    ...Object.keys(producers).sort().map(id=>{
      const {files,formats,note}=producers[id];
      return '| '+code([id])+' | '+code(files)+' | '+(code(formats)||'No direct reader')+' | '+note+' |';
    }),
    '',
    end,
  ].join('\n');
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const file=new URL('../docs/native-reports.md',import.meta.url);
  const text=await readFile(file,'utf8');
  const a=text.indexOf(start),b=text.indexOf(end);
  if(a<0||b<=a||a!==text.lastIndexOf(start)||b!==text.lastIndexOf(end))throw Error('Missing or duplicate inventory markers');
  await writeFile(file,text.slice(0,a)+table()+text.slice(b+end.length));
}
