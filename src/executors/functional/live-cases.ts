import { execFile } from 'node:child_process';
import { open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';

// Newman's reporter and pytest's plugin append one line for each finished case to this file
// of the private run directory. They stop at the size that the complete report may have.
export const liveFile = 'live-cases.ldjson';
const limit = 16 * 1024 * 1024;

export const livePytestPlugin = 'miniperf_live_cases';
// pytest's own JUnit writer makes each testcase element, so a case that is sent early
// is the same as in the complete report. Only the controller of xdist has that writer.
const python = `import json
import os
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

import pytest

PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), '${liveFile}')


class Live:
    def __init__(self, xml, address):
        self.xml = xml
        self.address = address
        self.written = 0
        self.off = False
        self.last = {}
        self.again = set()
        self.complete = xml.finalize
        xml.finalize = self.finalize

    def finalize(self, report):
        reporter = None
        try:
            # The one that complete() closes. The keys of this table differ between pytest versions.
            reporter = self.xml.node_reporter(report)
        except Exception:
            self.off = True
        self.complete(report)
        # A test has more elements after another attempt, or when its call and its teardown both fail.
        # The report at the end keeps the last.
        if not self.off and reporter is not None:
            self.last[report.nodeid] = reporter

    def pytest_runtest_logreport(self, report):
        if report.outcome == 'rerun':
            self.again.add(report.nodeid)

    # Runs after all attempts of a test. pytest-rerunfailures runs it after each attempt, and
    # gives an attempt that another one follows a report with the outcome rerun.
    @pytest.hookimpl(trylast=True)
    def pytest_runtest_logfinish(self, nodeid):
        reporter = self.last.pop(nodeid, None)
        if nodeid in self.again:
            self.again.discard(nodeid)
            return
        if self.off or reporter is None:
            return
        try:
            start = getattr(self.xml, 'suite_start', None)
            start = start.as_utc() if start is not None else datetime.fromtimestamp(self.xml.suite_start_time, timezone.utc)
            line = (json.dumps(dict(timestamp=start.isoformat(), case=ET.tostring(reporter.to_xml(), encoding='unicode'))) + '\\n').encode('ascii')
            self.written += len(line)
            if self.written > ${limit}:
                self.off = True
                return
            with open(PATH, 'ab') as stream:
                stream.write(line)
        except Exception:
            self.off = True

    # The report at the end keeps the last case of a name. Where a name can come twice, send nothing early.
    def unique(self, ids):
        names = [tuple('.'.join(part) for part in (name[:-1], name[-1:])) for name in map(self.address, ids)]
        if len(set(names)) != len(names):
            self.off = True

    def pytest_collection_finish(self, session):
        self.unique([item.nodeid for item in session.items])
        # This fixture lets a test choose its name in the report.
        if any('record_xml_attribute' in getattr(item, 'fixturenames', ()) for item in session.items):
            self.off = True

    @pytest.hookimpl(optionalhook=True)
    def pytest_xdist_node_collection_finished(self, node, ids):
        self.unique(ids)
        if node.config.getoption('dist', 'no') == 'each':
            self.off = True


@pytest.hookimpl(trylast=True)
def pytest_configure(config):
    try:
        from _pytest.junitxml import mangle_test_address, xml_key
        xml = config.stash.get(xml_key, None)
        if xml is not None:
            config.pluginmanager.register(Live(xml, mangle_test_address))
    except Exception:
        pass
`;

export function preparePytestLive(dir: string) {
  return writeFile(join(dir, livePytestPlugin + '.py'), python, {mode:0o600});
}

/** A command of the user may change the module path, and pytest ends at once when it cannot find a plugin.
 * Ask with --help: --version of pytest 9 loads no plugin. */
export function loadsPytestLive(file: string, args: string[], options: {cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal}): Promise<boolean> {
  return new Promise(done => { execFile(file, args, {...options, timeout:30_000, windowsHide:true}, error => done(!error)).stdin?.end(); });
}

/** Give each whole line that was added since the last call. A half line waits for the next call. */
export async function drainLines(run: {report: string; offset: number}, block: number, oversized: string, line: (text: string) => void): Promise<void> {
  let file;
  try { file = await open(run.report, 'r'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  try {
    for (;;) {
      const added = (await file.stat()).size - run.offset;
      if (added <= 0) break;
      const buffer = Buffer.alloc(Math.min(block, added));
      const {bytesRead} = await file.read(buffer, 0, buffer.length, run.offset);
      const end = buffer.subarray(0, bytesRead).lastIndexOf(10);
      if (end < 0) {
        if (bytesRead === block) throw new Error(oversized);
        break;
      }
      for (const text of buffer.toString('utf8', 0, end).split('\n')) {
        line(text);
        run.offset += Buffer.byteLength(text) + 1;
      }
    }
  } finally { await file.close(); }
}

export type LiveCase = { key: string; events: Parameters<LifecycleContext['emit']>[0][] };

/** Send the cases that finished while the tool runs. The complete report at the end has all of
 * them, so a line that cannot be read only ends the early sending. */
export function liveCases(dir: string, read: (line: string) => LiveCase) {
  const file = {report:join(dir, liveFile), offset:0};
  const sent = new Set<string>();
  let broken = false;
  return {
    sent,
    async drain(context: LifecycleContext) {
      if (broken) return;
      const cases: LiveCase[] = [];
      try { await drainLines(file, limit, 'Oversized live case', line => { cases.push(read(line)); }); }
      catch { broken = true; }
      for (const item of cases) {
        if (sent.has(item.key)) continue;
        for (const event of item.events) await context.emit(event);
        sent.add(item.key);
      }
    },
  };
}
