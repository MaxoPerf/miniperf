import type {ControlIpcOptions} from './ipc.js';

export function takeControlOptions(localJourney=false): (ControlIpcOptions & {sessionId?:string}) | undefined {
  const {MINIPERF_CONTROL_SOCKET:path, MINIPERF_CONTROL_TOKEN:token, MINIPERF_CONTROL_RUN_ID:expected, MINIPERF_CONTROL_SESSION_ID:sessionId,
    MAXOPERF_RUN_ID:managedRun, MAXOPERF_RUNNER_ID:managedRunner} = process.env;
  delete process.env.MINIPERF_CONTROL_TOKEN;
  delete process.env.MINIPERF_CONTROL_SOCKET;
  delete process.env.MINIPERF_CONTROL_SESSION_ID;
  if (path === undefined && token === undefined) return undefined;
  const runId=expected ?? managedRun;
  const runnerId=managedRunner??(localJourney&&!managedRun?'local':undefined);
  if(localJourney&&(!expected||!/^[-A-Za-z0-9_]{1,128}$/.test(expected)))throw Error('Invalid local control run ID');
  if (!path || !token || !runnerId || !runId || (managedRun && managedRun !== runId)) throw new Error('Incomplete or conflicting managed control configuration');
  if (sessionId!==undefined && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(sessionId)) throw Error('Invalid control session identifier');
  return {path, token, runId,runnerId,sessionId};
}
