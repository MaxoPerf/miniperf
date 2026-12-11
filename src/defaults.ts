import {defaultJmeterPluginIds} from './executors/load/jmeter-baseline.js';
import {builtinClasses, defaultJmeterProperties, jmeterProtocolHandlers} from './builtin-modules.js';

const modules:Record<string,Record<string,unknown>> = Object.fromEntries(
  Object.entries(builtinClasses).map(([className,name]) => [name,{class:className}]));
modules.final_stats = {...modules['final-stats']};
const {http,mqtt,grpc} = jmeterProtocolHandlers;
modules.jmeter['protocol-handlers'] = {http,mqtt,grpc};
modules['remote-jmeter']['protocol-handlers'] = {http,mqtt,grpc};
modules.jmeter.properties = defaultJmeterProperties;
modules.gatling.properties = {'gatling.data.file.bufferSize':256};
modules.jmeter.plugins = defaultJmeterPluginIds;
modules['jmx-rampup'].enabled = false;
modules.cloud['default-location'] = 'us-central1-a';

/** Settings applied before machine, personal and project configuration. */
export const defaults = {
  modules,
  provisioning: 'local',
  reporting: ['final-stats','console'],
  services: [{module:'monitoring',local:[{metrics:process.platform === 'linux' ? ['cpu','mem','bytes-sent','bytes-recv','disk-read','disk-write','disk-space','engine-loop','conn-all'] : ['cpu','mem','disk-space','engine-loop']}]}],
  settings: {'default-executor': 'jmeter', aggregator: 'consolidator', env:{OBJC_DISABLE_INITIALIZE_FORK_SAFETY:'YES'}},
  cli: {linter: {disable:false, 'lint-and-exit':false, 'warn-on-unfamiliar-fields': false, 'ignored-warnings': []}},
  'cli-aliases': {
    cloud: {provisioning: 'cloud'},
    detach: {modules: {cloud: {detach: true}}},
    func: {modules: {console: {disable:true}}, settings: {aggregator:'functional-consolidator'}},
    gui: {modules: {jmeter: {gui:true}}},
    'install-tools': {services:['install-checker']},
    local: {provisioning:'local'},
    locations: {provisioning:'cloud', modules:{cloud:{'dump-locations':true}}},
    report: {reporting:['blazemeter']},
    public: {modules:{blazemeter:{'public-report':true}}},
    sequential: {modules:{local:{sequential:true}}},
    lint: {cli:{linter:{'lint-and-exit':true}}},
    nolint: {cli:{linter:{disable:true}}},
  },
};
