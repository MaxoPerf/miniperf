import type {ControlIpcOptions} from './ipc.js';

export function takeControlOptions(): (ControlIpcOptions & {sessionId?:string}) | undefined {
  const {MINIPERF_CONTROL_SOCKET:path, MINIPERF_CONTROL_TOKEN:token, MINIPERF_CONTROL_RUN_ID:expected, MINIPERF_CONTROL_SESSION_ID:sessionId,
    MAXOPERF_RUN_ID:managedRun, MAXOPERF_RUNNER_ID:runnerId} = process.env;
  delete process.env.MINIPERF_CONTROL_TOKEN;
  delete process.env.MINIPERF_CONTROL_SOCKET;
  delete process.env.MINIPERF_CONTROL_SESSION_ID;
  if (path === undefined && token === undefined) return undefined;
  const runId=expected ?? managedRun;
  if (!path || !token || !runnerId || !runId || (managedRun && managedRun !== runId)) throw new Error('Incomplete or conflicting managed control configuration');
  if (sessionId!==undefined && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(sessionId)) throw Error('Invalid control session identifier');
  return {path, token, runId,runnerId,sessionId};
}
