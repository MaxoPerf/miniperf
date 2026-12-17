import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const shipped = new URL('./helper.cjs', import.meta.url);
const expected = 'fe4c612e0143a2574bc6826c7ac8704d0cac2a0b00be35d24d892b70612a9828';
const helper = projectDir => join(projectDir, 'installed-helper.cjs');

/** @type {import('@maxoperf/miniperf-sdk').Plugin} */
export default {
  manifest: {
    id:'fixture', packageVersion:'1.0.0', sdkVersion:'^0.1.0',
    configSchema:{type:'object', properties:{version:{const:'1.0.0'}}, required:['version'], additionalProperties:false},
    hooks:[], sampleKinds:[], controls:[], capabilities:[],
  },
  contributions: {
    installers: {
      helper: {async install(config, context) {
        if (context.interactive !== false) throw new Error('expected noninteractive provisioning');
        const target = helper(context.projectDir);
        const installed = await readFile(target).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if (!installed || createHash('sha256').update(installed).digest('hex') !== expected) {
          if (context.offline) throw new Error('offline cache missing or corrupt');
          await copyFile(shipped, target);
        }
        const probe = spawnSync(process.execPath, [target, '--version'], {encoding:'utf8'});
        if (probe.status !== 0 || probe.stdout.trim() !== 'fixture helper ' + config.version) throw new Error('version probe failed');
        console.log(probe.stdout.trim());
      }},
      excluded: {install() { throw new Error('excluded installer ran'); }},
    },
    tools: {
      echo: {run(args, context) {
        if (!context.offline || context.interactive !== false) throw new Error('expected offline noninteractive command');
        const result = spawnSync(process.execPath, [helper(context.projectDir), ...args], {stdio:'inherit'});
        if (result.error) throw result.error;
        return result.status;
      }},
      wait: {async run(args, context) {
        process.send('ready');
        try { await sleep(30000, undefined, {signal:context.signal}); }
        catch (error) { if (error.name !== 'AbortError') throw error; }
        process.stdout.write('cancelled');
        return 0;
      }},
      invalid: {run() { return 256; }},
      failed: {run(args, context) { context.reportFailure(new Error('reported failure')); return 0; }},
    },
  },
};
