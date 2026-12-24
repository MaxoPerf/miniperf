#!/usr/bin/env bash
# Extract the fixture broker and clients without starting a system-wide broker on 1883.
set -euo pipefail
: "${RUNNER_TEMP:?}" "${GITHUB_ENV:?}"
dir=$(mktemp -d "$RUNNER_TEMP/mqtt-XXXXXX")
(
  cd "$dir"
  sudo apt-get -o Acquire::Retries=5 -qq update
  apt-get -o Acquire::Retries=5 download mosquitto mosquitto-clients
  packages=(mosquitto_*.deb mosquitto-clients_*.deb)
  deps=()
  for deb in "${packages[@]}"; do
    deps+=("$(dpkg-deb -f "$deb" Depends)")
    dpkg-deb -x "$deb" extracted
  done
  sudo apt-get -o Acquire::Retries=5 satisfy --no-install-recommends -y "${deps[@]}"
)
printf 'MINIPERF_TEST_MOSQUITTO=%s/extracted/usr/sbin/mosquitto\nMINIPERF_TEST_MOSQUITTO_PUB=%s/extracted/usr/bin/mosquitto_pub\nMINIPERF_TEST_MOSQUITTO_SUB=%s/extracted/usr/bin/mosquitto_sub\n' "$dir" "$dir" "$dir" >> "$GITHUB_ENV"
node --input-type=module - "$dir" <<'JS'
import {appendFileSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {prepareJmeterProtocolPlugins} from './dist/executors/load/jmeter-protocol-plugins.js';
import {defaultJmeterPluginIds} from './dist/executors/load/jmeter-baseline.js';
const cache=resolve('.native-tools/cache');
// A download can stall, so each attempt is short. Finished files stay in the cache.
const prepare=async(directory,plugins)=>{
  for(let attempt=1;;attempt++){
    try{return await prepareJmeterProtocolPlugins(directory,'',{plugins,'cache-dir':cache},process.env,AbortSignal.timeout(120000));}
    catch(error){
      if(attempt===4)throw error;
      console.error('Attempt '+attempt+': '+error.message);
      rmSync(directory,{recursive:true,force:true});
    }
  }
};
const plugins=join(process.argv[2],'plugins');
await prepare(plugins,['mqtt-xmeter=2.0.2','jmeter-grpc-request=1.2.6','bzm-random-csv=0.8','bzm-rte=3.3.1']);
const baseline=join(process.argv[2],'baseline');
await prepare(baseline,defaultJmeterPluginIds);
appendFileSync(process.env.GITHUB_ENV,'MINIPERF_TEST_JMETER_BASELINE_DIR='+baseline+'\n');
appendFileSync(process.env.GITHUB_ENV,'MINIPERF_TEST_JMETER_PROTOCOL_CACHE='+cache+'\n');
appendFileSync(process.env.GITHUB_ENV,'MINIPERF_JMETER_RANDOM_CSV_JAR='+join(plugins,'jmeter-plugins-random-csv-data-set-0.8.jar')+'\n');
JS
