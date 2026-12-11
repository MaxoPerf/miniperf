import { jmeterConcurrencyPlugin, jmeterThroughputPlugin, type JmeterPluginFile } from './jmeter-plugins.js';

function maven(path:string, sha256:string): JmeterPluginFile {
  return {file:path.split('/').at(-1)!, url:'https://repo.maven.apache.org/maven2/'+path, sha256};
}

const baselineCommon = maven('kg/apc/jmeter-plugins-cmn-jmeter/0.7/jmeter-plugins-cmn-jmeter-0.7.jar',
  '98124a4ea7c68f099835a00d91ce84b3d0e537d88dd4ca63ba8af704193bf3e6');
const jsonLib = maven('net/sf/json-lib/json-lib/2.4/json-lib-2.4-jdk15.jar',
  '8290f8871ebd3db52e36c6fa844fe172895b2c714ea589cfed3d78ad9c01a924');
const snakeYaml = maven('org/yaml/snakeyaml/2.0/snakeyaml-2.0.jar',
  '880c9d896e4b74a06c549c15ca496450165d6909fa15d7e662bee8f6a66d7afa');
const perfMon = maven('kg/apc/perfmon/2.2.2/perfmon-2.2.2.jar',
  '0c5212869802d71d3c88a8c4d357f34f15bead3b3fa94727b6404928d78a5d3e');
const cmdRunner = maven('kg/apc/cmdrunner/2.3/cmdrunner-2.3.jar',
  'f7674154e38428e6bab0261c7dc8af1b9c59f241df4d58a077462432b8fac64e');

interface BaselinePlugin {id:string; version:string; jar:JmeterPluginFile; dependencies:JmeterPluginFile[]; matches:RegExp}
function baseline(name:string, version:string, artifact:string | JmeterPluginFile, matches:RegExp, extra:JmeterPluginFile[]=[]):BaselinePlugin {
  const component='jmeter-plugins-'+name;
  const jar=typeof artifact==='string' ? maven(`kg/apc/${component}/${version}/${component}-${version}.jar`,artifact) : artifact;
  return {id:'jpgc-'+name,version,jar,dependencies:[baselineCommon,...extra],matches};
}

// The plugin manager's nine base IDs are unversioned in configuration. Acquisition uses these pins.
export const jmeterBaselinePlugins = [
  baseline('casutg','3.1.1',jmeterConcurrencyPlugin,
    /com\.blazemeter\.jmeter\.(?:threads\.(?:arrivals|concurrency)\.|control\.VirtualUserController|reporters\.FlushingResultCollector)|kg\.apc\.jmeter\.threads\.(?:Stepping|Ultimate)ThreadGroup/),
  baseline('dummy','0.4','a0e75fe56cd571a5ac35a7691962104d296907858046e0f1dfff5c679f05fa8b',
    /kg\.apc\.jmeter\.(?:samplers\.DummySampler|modifiers\.DummySubPostProcessor)/),
  baseline('ffw','2.0','b7ac1199ddc53fdd10795b69aa0fcc6d7a2c7174d496d1e44919f7835e9b70ce',
    /kg\.apc\.jmeter\.reporters\.FlexibleFileWriter/),
  baseline('fifo','0.2','de9b767674f71c7593588c5c9391b4b605b1f8c111ff4b786e91c32d9cdb41c8',
    /kg\.apc\.jmeter\.modifiers\.Fifo(?:Pop|Put)|__fifo(?:Get|Pop|Put|Size)\s*(?:\(|\})/),
  baseline('functions','2.2','f6da27aa2f170bf55e550e110a3ff878bec31161c60fc3028215ce704174f3d8',
    /kg\.apc\.jmeter\.functions\.|__(?:MD5|base64Decode|base64Encode|caseFormat|chooseRandom|doubleSum|env|if|isDefined|iterationNum|lowercase|strLen|strReplace|substring|uppercase)\s*(?:\(|\})/),
  baseline('json','2.7','2de81a83f5a1efdfa3ff091c445e341069ed7a232b3bed79bff6150ee6c3bfec',
    /com\.atlantbh\.jmeter\.plugins\.(?:jsontoxmlconverter|jsonutils)\./, [jsonLib,snakeYaml]),
  baseline('perfmon','2.1','3258153aa56beed3a948433ff47bd845309e9c57d0644cdbb96d29eb254d5df0',
    /kg\.apc\.jmeter\.(?:perfmon\.PerfMonCollector|vizualizers\.PerfMonGui)/, [perfMon,cmdRunner]),
  baseline('prmctl','0.4','1ec31415bb4d1ec4ec8f129dbc783e3636e4f1da7b0ce69ea2b16ab0a9fc4566',
    /kg\.apc\.jmeter\.control\.(?:ParameterizedController|sampler\.SetVariablesAction)/),
  baseline('tst','2.6',jmeterThroughputPlugin,
    /kg\.apc\.jmeter\.timers\.VariableThroughputTimer|__tstFeedback\s*(?:\(|\})/),
];

export const defaultJmeterPluginIds = jmeterBaselinePlugins.map(plugin=>plugin.id);
export {baselineCommon};
