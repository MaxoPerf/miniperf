import {appendFileSync, writeFileSync} from 'node:fs';
import {SDK_VERSION} from '@maxoperf/miniperf-sdk';
const mode = process.env.FIXTURE_MODE;
const legacy = mode==='legacy' || mode==='sample-only';
const mark = (role,phase) => appendFileSync('trace',role+' '+phase+'\n');
function hooks(role) {
  let release, polls=0;
  return {
    prepare() {mark(role,'prepare'); if (mode==='prepare' && role==='reporter') throw Error('prepare-fault');},
    startup() {mark(role,'startup'); if (mode==='startup' && role==='reporter') throw Error('startup-fault');},
    async check(ctx) {
      mark(role,'check');
      if (role==='reporter') return mode==='reporter-stop';
      if (role!=='provider') return false;
      if (mode==='signal') {
        writeFileSync('ready',String(process.pid));
        await new Promise(resolve=>{
          const timer=setInterval(()=>{},1000);
          release=()=>{clearInterval(timer);resolve();};
        });
        return false;
      }
      if (++polls===1 && mode==='poll') return false;
      await ctx.emit({kind:'fixture-event',timestamp:Date.now()});
      if (mode==='failure') throw Error('primary-check-fault');
      return mode!=='reporter-stop';
    },
    shutdown(ctx) {
      mark(role,'shutdown'); release?.();
      if (mode==='failure' && role==='provider') {
        if (!ctx.signal.aborted) throw Error('missing aborted signal');
        throw Error('secondary-shutdown-fault');
      }
    },
    postProcess() {mark(role,'postProcess');}
  };
}
const factory=role=>({create(){return hooks(role);}});
export default {
  manifest:{id:'fixture',packageVersion:'1.0.0',sdkVersion:'^'+SDK_VERSION,configSchema:{type:'object'},
    hooks:[],sampleKinds:['fixture-event'],controls:[],capabilities:legacy || process.env.FIXTURE_CAP_OPTIONAL==='1'?[]:['reporter:lifecycle']},
  contributions:{
    services:{svc:factory('service')}, provisioners:{work:factory('provider')}, executors:{work:factory('provider')},
    aggregators:{agg:{create(){return {...hooks('aggregator'),onSample(){mark('aggregator','onSample');}};}}},
    reporters:{out:{...(legacy?{}:hooks('reporter')),onSample(){mark('reporter','onSample');},...(mode!=='sample-only' && {flush(){mark('reporter','flush');}})}}
  }
};
