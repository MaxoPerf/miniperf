import { stat, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import type { GatlingRequest } from './gatling-log.js';

// A source-file launcher lets the same JDK discover and run a simulation.
// Inspect the input archive only, without initializing unrelated classes.
const launcher = `import java.util.jar.JarFile;
import java.lang.reflect.Modifier;
class RunSimulation {
  public static void main(String[] args) throws Exception {
    String selected = args[0];
    try (var jar = new JarFile("lib/input-0.jar")) {
      if (!selected.isEmpty() && jar.getEntry(selected.replace('.', '/') + ".class") == null)
        throw new ClassNotFoundException(selected);
      if (selected.isEmpty()) {
        var entries = jar.entries();
        while (entries.hasMoreElements()) {
          var name = entries.nextElement().getName();
          if (!name.endsWith(".class") || name.startsWith("META-INF/") || name.equals("module-info.class")) continue;
          var candidate = Class.forName(name.substring(0,name.length()-6).replace('/', '.'), false,
                                        ClassLoader.getSystemClassLoader());
          if (!io.gatling.core.scenario.Simulation.class.isAssignableFrom(candidate)
              && !io.gatling.javaapi.core.Simulation.class.isAssignableFrom(candidate)) continue;
          if (Modifier.isAbstract(candidate.getModifiers())) continue;
          if (!selected.isEmpty()) throw new IllegalArgumentException("more than 1 simulation is available");
          selected = candidate.getName();
        }
        if (selected.isEmpty()) throw new IllegalArgumentException("No simulations to run");
      }
    }
    io.gatling.app.Gatling.main(new String[]{"-s", selected, "-rf", args[1], "-nr"});
  }
}`;

export async function legacyArgs(
  project: string,
  path: unknown,
  stage: string,
  jars: string[],
  selected: string,
  results: string,
  buffer?: number,
) {
  if (typeof path !== 'string' || !path)
    throw Error('Gatling 3.9.5 requires modules.gatling.path pointing at its distribution');
  const root = resolve(project, path);
  const home = /^gatling\.(sh|bat)$/i.test(basename(root)) ? dirname(dirname(root)) : root;
  const lib = join(home, 'lib');
  if (
    !(await stat(join(lib, 'gatling-app-3.9.5.jar')).then(
      (s) => s.isFile(),
      () => false,
    ))
  )
    throw Error('Expected the Gatling 3.9.5 distribution at modules.gatling.path');
  if (home.includes(delimiter)) throw Error('Gatling distribution path contains a classpath delimiter');
  await writeFile(join(stage, 'RunSimulation.java'), launcher, { mode: 0o600 });
  return [
    '-Dgatling.data.enableAnalytics=false',
    '-Dgatling.http.warmUpUrl=',
    ...(buffer ? ['-Dgatling.data.file.bufferSize=' + buffer] : []),
    '-cp',
    [join(home, 'conf'), join(lib, '*'), ...jars].join(delimiter),
    'RunSimulation.java',
    selected,
    results,
  ];
}

export function parseGatling395(data: Buffer): GatlingRequest[] {
  const rows: GatlingRequest[] = [];
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(data).split(/\r?\n/);
  const header = lines.shift()?.split('\t');
  if (header?.[0] !== 'RUN' || header.at(-1) !== '3.9.5') throw Error('Expected Gatling 3.9.5 text log');
  for (const line of lines) {
    if (!line) continue;
    const [kind, group, label, from, to, status, ...rest] = line.split('\t');
    if (kind === 'USER' || kind === 'GROUP') continue;
    const start = Number(from),
      end = Number(to);
    if (
      kind !== 'REQUEST' ||
      !label ||
      !/^\d+$/.test(from) ||
      !/^\d+$/.test(to) ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end < start ||
      !['OK', 'KO'].includes(status)
    )
      throw Error('Invalid Gatling 3.9.5 request record');
    rows.push({
      label,
      groups: group ? group.split(',') : [],
      timestampMs: end,
      elapsedMs: end - start,
      passed: status === 'OK',
      message: rest.join('\t'),
    });
  }
  return rows;
}
