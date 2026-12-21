import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {defaultGatlingVersion,type GatlingVersion} from '../executors/load/gatling-api-pom.js';

const probes:Record<string,{variable:string;binary:string;args:string[];version:RegExp}>={
  k6:{variable:'MINIPERF_K6_PATH',binary:'k6',args:['version'],version:/^k6 v(\d+\.\d+\.\d+)/m},
  jmeter:{variable:'MINIPERF_JMETER_PATH',binary:'jmeter',args:['-j','/dev/null','--version'],version:/ (\d+\.\d+(?:\.\d+)?)[ \t]*$/m},
  locust:{variable:'MINIPERF_LOCUST_PATH',binary:'locust',args:['--version'],version:/^locust (\d+\.\d+\.\d+)/m},
};

/** A pinned project never runs on another driver. Unknown counts as a mismatch. */
export async function requireDriverVersion(executor:string,pinned:string,signal:AbortSignal,gatlingVersion:GatlingVersion=defaultGatlingVersion){
  let found:string|undefined;
  // Gatling is the dependency MiniPerf writes into the build, not an installed binary.
  if(executor==='gatling')found=gatlingVersion;
  else{
    const probe=probes[executor];
    const output=await promisify(execFile)(process.env[probe.variable]||probe.binary,probe.args,
      {signal,timeout:30000}).then(r=>r.stdout+r.stderr,()=>'');
    signal.throwIfAborted();
    found=probe.version.exec(output)?.[1];
  }
  if(found!==pinned)throw Error('Driver mismatch: the project pins '+executor+' '+pinned+', '+
    (found?'this host runs '+found:'and the installed version cannot be read'));
}
