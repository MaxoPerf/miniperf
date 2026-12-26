import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ArchivePin, PinnedFile } from './table.js';

/** JUnit's console launcher and TestNG with the libraries it needs: one jar each, from Maven Central, with the digest that Central publishes. */
export const jvmVersions = { junit: '1.14.5', testng: '7.10.2' } as const;

const central = 'https://repo1.maven.org/maven2/';
const jar = (path: string, sha256: string): PinnedFile => ({ url: central + path, sha256, file: path.split('/').at(-1)! });

/** A jar is no archive: it is copied into the stage folder as it is. */
const copyJar = (file: string) => async (archive: string, stage: string) => { await mkdir(stage, { recursive: true }); await cp(archive, join(stage, file)); };

export const junitConsoleJar = `junit-platform-console-standalone-${jvmVersions.junit}.jar`;
export const testngJar = `testng-${jvmVersions.testng}.jar`;

export function jvmPin(name: keyof typeof jvmVersions): ArchivePin {
  if (name === 'junit') {
    return { kind: 'archive', version: jvmVersions.junit, format: 'zip', check: junitConsoleJar, unpack: copyJar(junitConsoleJar),
      archive: jar(`org/junit/platform/junit-platform-console-standalone/${jvmVersions.junit}/${junitConsoleJar}`, 'beab16fb1a3e7d474e5831a9d6411f31c2e6f58b3b3330e4fd6dd84a296211fb') };
  }
  // TestNG 7.10.2 needs JCommander and SLF4J; its report pages use jQuery.
  return { kind: 'archive', version: jvmVersions.testng, format: 'zip', check: testngJar, unpack: copyJar(testngJar),
    archive: jar(`org/testng/testng/${jvmVersions.testng}/${testngJar}`, '225fd56447f2e5e439db3b483a79cd9f294fad9f357f8352b12ee6a3411ebb15'),
    extra: [jar('com/beust/jcommander/1.82/jcommander-1.82.jar', 'deeac157c8de6822878d85d0c7bc8467a19cc8484d37788f7804f039dde280b1'),
      jar('org/slf4j/slf4j-api/1.7.36/slf4j-api-1.7.36.jar', 'd3ef575e3e4979678dc01bf1dcce51021493b4d11fb7f1be8ad982877c16a1c0'),
      jar('org/webjars/jquery/3.7.1/jquery-3.7.1.jar', '262016dd3a559df87aefbe392804e9bf620787c9204c0ab8522d4c231ea65097')] };
}
