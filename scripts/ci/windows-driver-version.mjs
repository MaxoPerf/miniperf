import { spawnSync } from 'node:child_process';

// Avoid launching ChromeDriver solely for diagnostics on a cold Windows runner.
export function windowsDriverVersion(driver, run = spawnSync) {
  const options = {encoding:'utf8', windowsHide:true, killSignal:'SIGKILL'};
  const metadata = run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '[System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:DRIVER_FILE).ProductVersion',
  ], {...options, timeout:10000, env:{...process.env, DRIVER_FILE:driver}});
  const version = metadata.stdout?.trim();
  if (!metadata.error && metadata.status === 0 && /^[1-9]\d*\.\d+\.\d+\.\d+$/.test(version)) return version;

  console.warn('ChromeDriver metadata unavailable (' + failure(metadata) + '), checking --version.');
  const cli = run(driver, ['--version'], {...options, timeout:30000});
  const match = cli.stdout?.trim().match(/^ChromeDriver ([1-9]\d*\.\d+\.\d+\.\d+)(?:\s|$)/);
  if (!cli.error && cli.status === 0 && match) return match[1];
  throw new Error('ChromeDriver --version failed (' + failure(cli) + ')');
}

function failure(result) {
  return result.error?.code ?? result.signal ?? (result.status === 0 ? 'invalid version' : 'exit ' + result.status);
}
