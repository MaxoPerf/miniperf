#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { CliArgumentError, defaultConfigFiles, ensurePersonalConfig, expandShorthands, helpText, parseArguments } from './arguments.js';
import { createEarlyLogger, createRunArtifacts, type RunArtifacts } from './artifacts.js';
import { compileConfig } from './config.js';
import { defaults } from './defaults.js';
import { lintConfig } from './lint.js';
import { compilePlan, mapping } from './plan.js';
import { runSession } from './session.js';

async function main(argv: string[]): Promise<number> {
  const options = parseArguments(argv);
  if (options.help) { process.stdout.write(helpText); return 0; }
  if (options.version) {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`miniperf ${pkg.version}\n`); return 0;
  }
  const logger = createEarlyLogger({logPath:options.logFile ?? undefined, consoleLevel:options.verbose ? 'debug' : options.quiet ? 'warning' : 'info', verbose: options.verbose});
  const personal = ensurePersonalConfig({noSystemConfigs:options.noSystemConfigs, homeDir:homedir()});
  const system = defaultConfigFiles({noSystemConfigs:options.noSystemConfigs}).filter(path => path !== personal);
  const input = expandShorthands(options.configFiles);
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error('Interrupted'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let artifacts: RunArtifacts | undefined;
  try {
    const compiled = await compileConfig([...(personal ? [personal] : []), ...input.files], {
      defaults:options.noSystemConfigs ? {} : defaults, baseFiles:system,
      generated:input.generated.map(item => item.config), aliases:options.aliases, overrides:options.overrides,
    });
    const settings = mapping(compiled.config.settings, 'settings');
    const directory = settings['artifacts-dir'];
    if (directory !== undefined && typeof directory !== 'string') throw new Error('settings.artifacts-dir must be a path');
    artifacts = createRunArtifacts({directory, effective:compiled.config, merged:compiled.merged, logger});
    const config = compiled.applyEnvironment(process.env, artifacts.directory);
    artifacts.capture('effective', config);
    artifacts.write('info', `Artifacts dir: ${artifacts.directory}`);
    const lint = lintConfig(config);
    for (const problem of lint.problems) artifacts.write('warning', `${problem.identifier} ${problem.path.join('.')}: ${problem.message}`);
    if (lint.exitCode !== null) return lint.exitCode;
    const projectFile = input.files.find(path => !/^https?:\/\//i.test(path));
    const result = await runSession(compilePlan(config), config, {
      projectDir: projectFile ? dirname(resolve(projectFile)) : process.cwd(), signal:controller.signal,
    });
    artifacts.write('info', `Completed · ${result.samples} samples`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.write('error', message);
    return controller.signal.aborted ? 2 : 1;
  } finally {
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
    logger.close();
  }
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`miniperf: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = error instanceof CliArgumentError ? 2 : 1;
}
