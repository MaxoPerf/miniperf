/** Settings applied before machine, personal and project configuration. */
export const defaults = {
  provisioning: 'local',
  reporting: ['final-stats','console'],
  services: [{module:'monitoring',local:[{metrics:process.platform === 'linux' ? ['cpu','mem','bytes-sent','bytes-recv','disk-read','disk-write','disk-space','engine-loop','conn-all'] : ['cpu','mem','disk-space','engine-loop']}]}],
  settings: {'default-executor': 'jmeter', aggregator: 'consolidator'},
  cli: {linter: {'warn-on-unfamiliar-fields': false, 'ignored-warnings': []}},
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
