// node scripts/check-api-engine-slo.mjs results.json [docs/api-engine-slo.json]
import {readFileSync} from 'node:fs';
import {evaluateSlo} from './api-engine-slo.mjs';

const [file,slo='docs/api-engine-slo.json']=process.argv.slice(2);
if(!file||process.argv.length>4)throw Error('Usage: check-api-engine-slo.mjs RESULTS.json [SLO.json]');
const violations=evaluateSlo(JSON.parse(readFileSync(file,'utf8')),JSON.parse(readFileSync(slo,'utf8')));
for(const text of violations)console.error('SLO violation: '+text);
if(violations.length)process.exit(1);
console.log('API engine SLOs met');
