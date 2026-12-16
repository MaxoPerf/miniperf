// Dry run of a runtime plugin release: one archive per engine from the pinned public commit, plus SHA256SUMS.
// Writes local files only. It never tags, pushes or publishes.
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';

const [source,output,version]=process.argv.slice(2);
if(!source||!output||!/^\d+\.\d+\.\d+$/.test(version??''))
  throw Error('Usage: node scripts/plugin-release.mjs CHECKOUT NEW_OUTPUT_DIR VERSION');
const pin=readFileSync(new URL('runtime-plugins.rev',import.meta.url),'utf8').trim();
mkdirSync(resolve(output));
const sums=['k6','jmeter','locust','gatling'].map(engine=>{
  const name=engine+'-api-runtime-'+version;
  const archive=execFileSync('git',['-C',resolve(source),'archive','--format=tar.gz','--prefix='+name+'/',pin,
    'LICENSE',engine+'/ai-runtime',engine+'/correlation'],{maxBuffer:64*1024*1024});
  writeFileSync(join(resolve(output),name+'.tar.gz'),archive);
  return createHash('sha256').update(archive).digest('hex')+'  '+name+'.tar.gz\n';
});
writeFileSync(join(resolve(output),'SHA256SUMS'),sums.join(''));
console.log('Dry run: '+sums.length+' archives of '+pin+'. Nothing was tagged or published.');
