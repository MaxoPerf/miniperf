import {hasPortableSteps} from './portable-executors.js';
export type LintPath = readonly (string | number)[];
export interface LintProblem {
  severity: 'Error' | 'Warning';
  identifier: string;
  path: LintPath;
  message: string;
}
export interface LintResult {
  enabled: boolean;
  problems: LintProblem[];
  /** null means execution should continue. */
  exitCode: 0 | 1 | null;
}

type Mapping = Record<string, unknown>;
const mapping = (value: unknown): value is Mapping => value !== null && typeof value === 'object' && !Array.isArray(value);
const top = ['cli', 'cli-aliases', 'execution', 'install-id', 'modules', 'provisioning', 'reporting', 'scenarios', 'settings', 'services', 'version', 'locations', 'locations-weighted', 'included-configs', 'telemetry'];
const executionFields = ['concurrency', 'iterations', 'hold-for', 'ramp-up', 'steps', 'throughput', 'files', 'scenario', 'scenario-id', 'scenario-ref', 'scenarioId', 'scenarioRef'];
const scenarioFields = ['script', 'requests', 'steps', 'retrieve-resources', 'variables', 'modifications', 'properties', 'headers', 'think-time', 'timeout', 'default-address', 'keepalive', 'follow-redirects', 'data-sources', 'data-offset', 'cookies'];

// Optimal string alignment distance: adjacent swaps count as one edit.
function distance(a: string, b: string): number {
  const d = Array.from({length: a.length + 1}, () => Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) d[i]![0] = i;
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + Number(a[i - 1] !== b[j - 1]));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
  }
  return d[a.length]![b.length]!;
}
const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Inspect a composed configuration without modifying it. */
export function lintConfig(config: unknown): LintResult {
  const root = mapping(config) ? config : {};
  const cli = mapping(root.cli) ? root.cli : {};
  const settings = mapping(cli.linter) ? cli.linter : {};
  const ignored = Array.isArray(settings['ignored-warnings']) ? settings['ignored-warnings'] : [];
  const problems: LintProblem[] = [];
  const report = (severity: LintProblem['severity'], identifier: string, path: LintPath, message: string) => {
    if (!ignored.includes(identifier)) problems.push({severity, identifier, path, message});
  };
  const typo = (path: LintPath, key: string, choices: string[]) => {
    let best = choices[0]!;
    let edits = distance(key, best);
    for (const choice of choices.slice(1)) {
      const current = distance(key, choice);
      if (current < edits) { best = choice; edits = current; }
    }
    if (edits <= 3) report('Warning', 'possible-typo', [...path, key], `unfamiliar name ${quote(key)}. Did you mean ${quote(best)}?`);
  };
  const replayNames=new Set<string>();
  const otherNames=new Set<string>();
  const portable = new Map<Mapping,'locust'|'jmeter'|'gatling'>();
  const checkScenario = (path: LintPath, scenario: Mapping) => {
    if (portable.has(scenario)) {
      if (Object.keys(scenario).length!==1 || !Array.isArray(scenario.steps) || !scenario.steps.length)
        report('Error','invalid-'+portable.get(scenario)+'-steps',path,'A portable API scenario requires only a nonempty steps list');
      return;
    }
    if (!('script' in scenario) && !('requests' in scenario)) report('Error', 'no-script-or-requests', path, "scenario doesn't define neither 'script' nor 'requests'");
    else if ('script' in scenario && 'requests' in scenario) report('Warning', 'script-and-requests', path, "scenario defines both 'script' and 'requests'");
  };
  const checkExecution = (path: LintPath, value: unknown) => {
    if (!mapping(value)) return;
    if (value.executor === 'external') {
      if(typeof value.cmdline!=='string'||!value.cmdline.trim()) report('Error','no-cmdline',path,'external requires cmdline');
      if('scenario' in value) report('Error','external-scenario',path,'external does not accept a scenario');
    } else if (!('scenario' in value) && value.executor !== 'external-results-loader') report('Error', 'no-scenario', path, "execution item doesn't specify scenario");
    for (const key of Object.keys(value)) if (!executionFields.includes(key)) typo(path, key, executionFields);
  };
  const scenarios = mapping(root.scenarios) ? root.scenarios : {};
  const nonempty = (value: unknown) => value != null && value !== false && value !== '' && value !== 0 && (!Array.isArray(value) || value.length > 0) && (!mapping(value) || Object.keys(value).length > 0);
  for (const key of Object.keys(root)) if (!top.includes(key)) typo([], key, top);
  if ('execution' in root) {
    const execution = root.execution;
    if (Array.isArray(execution)) execution.forEach((value, i) => checkExecution(['execution', i], value));
    else if (mapping(execution)) {
      report('Warning', 'single-execution', ['execution'], "'execution' should be a list");
      checkExecution(['execution'], execution);
    } else report('Error', 'execution-non-list', ['execution'], "'execution' should be a list");
    if (Array.isArray(execution)) execution.forEach((value, i) => {
      if (!mapping(value)) return;
      const scenario = value.scenario;
      const scenarioPath: LintPath = typeof scenario === 'string' ? ['scenarios', scenario] : ['execution', i, 'scenario'];
      const resolved = typeof scenario === 'string' ? scenarios[scenario] : scenario;
      if(hasPortableSteps(value.executor) && mapping(resolved) && 'steps' in resolved)portable.set(resolved,value.executor);
      if ((!('executor' in value) || value.executor === 'jmeter') && nonempty(scenario) && mapping(resolved)) {
        for (const key of Object.keys(resolved)) if (!scenarioFields.includes(key)) typo(scenarioPath, key, scenarioFields);
      }
      // A file-backed replay can use a named scenario solely for its identity.
      // Keep script validation when another executor also uses that scenario.
      const replay=value.executor==='external-results-loader' && mapping(resolved) &&
        [value,resolved].some(item=>['data-file','data-file-pattern'].some(key=>
          typeof item[key]==='string' && item[key].trim()));
      if(typeof scenario==='string')(replay?replayNames:otherNames).add(scenario);
      if ('scenario' in value && !replay) {
        if (mapping(scenario)) checkScenario(['execution', i, 'scenario'], scenario);
        else if (typeof scenario === 'string' && !nonempty(resolved)) report('Error', 'undefined-scenario', ['execution', i, 'scenario'], `scenario ${quote(scenario)} is used but isn't defined`);
      }
    });
  }
  if (mapping(root.scenarios)) for (const name of Object.keys(root.scenarios).sort()) {
    if(replayNames.has(name) && !otherNames.has(name))continue;
    const scenario = root.scenarios[name];
    if (mapping(scenario)) checkScenario(['scenarios', name], scenario);
    else report('Error', 'scenario-non-dict', ['scenarios', name], 'scenario is not a dict');
  }
  // The reference currently reads but does not apply `disable`.
  return {enabled: true, problems, exitCode: settings['lint-and-exit'] ? (problems.length ? 1 : 0) : null};
}
