export const builtinAliases = {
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
};
