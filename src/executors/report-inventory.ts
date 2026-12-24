import {builtinClassNames} from '../builtin-modules.js';

type Producer={files:string[];formats:string[];note:string;classes:string[]};

// Keep the discovery result independent for each SDK caller. A file name alone
// cannot identify a parser (for example Mocha and JMeter each have two modes).
export function reportInventory():Record<string,Producer>{
  const entries:Record<string,Producer>={};
  function add(id:string,files:string[],formats:string[],note:string){
    entries[id]={files,formats,note,classes:Object.keys(builtinClassNames).filter(key=>builtinClassNames[key]===id)};
  }
  add('k6',['samples.jsonl','<worker>.jsonl','k6 CSV'],['k6-json','k6-csv'],'Use one worker per point stream. CSV needs the native header and Unix seconds.');
  add('jmeter',['samples.jtl'],['jmeter-csv','jmeter-xml'],'Check the content. Missing assertion evidence can leave CSV failures unclassified.');
  add('locust',['samples.jsonl'],['locust-requests','locust-workers'],'Choose request records or completed master deltas. Master statistics have no individual latency distribution.');
  add('molotov',['samples.jsonl'],['molotov-json'],'Request and transaction records. Exchange evidence stays local.');
  add('ab',['samples.tsv'],['ab-tsv'],'GNUplot timings omit HTTP outcomes.');
  add('gatling',['simulation.log'],['gatling-text','gatling-binary'],'Use text for 3.3–3.12 and binary for 3.13–3.14. Use matching host byte order for binary UTF-16. Text replay preserves 3.10 requests without assuming connection times. Group summaries are not additional requests.');
  add('grinder',['*-data.log'],['grinder-log'],'Labels are Test N. The replay does not read label logs.');
  add('siege',['stdout.log'],['siege-csv'],'Timestamped verbose CSV. Times without a zone use UTC.');
  add('tsung',['*.dump'],['tsung-log'],'Use a nonempty 13-field HTTP protocol dump.');
  add('vegeta',['results.gob','<index>.gob'],['vegeta-json'],'Convert retained Gob with vegeta encode -to=json before replay.');
  add('playwright',['playwright.json'],['playwright-json'],'Final attempt per test. Attachments are not reopened.');
  add('selenium',['transactions.ldjson','junit.xml','testng-results.tsv'],['selenium-ldjson','junit-xml','testng-tsv'],'Choose the generated journey, Python or TestNG report respectively.');
  add('wdio',['*.xml'],['junit-xml'],'Replay each JUnit reporter file separately. Cross-file assertion attempts are unavailable.');
  add('pytest',['junit.xml'],['junit-xml'],'Cases or enclosing suites need timestamps with a time zone.');
  add('apiritif',['iterations.ldjson','junit.xml'],['apiritif-ldjson','junit-xml'],'Use the iteration stream for generated tests. Wrapper XML loses iteration detail.');
  add('mocha',['native.json'],['mocha-json','mocha-isolated-json'],'Use suite or isolated case JSON for single runs. Scheduled passes publish case events without a retained native JSON file.');
  add('robot',['output.xml'],['robot-xml'],'Set TZ for unzoned times. Reused output paths can retain only the last iteration.');
  add('newman',['native.json'],['newman-json'],'Stock reports use the run epoch when per-request receipts are absent.');
  add('junit',['*.xml'],['junit-xml'],'Use a nonempty engine report with zoned timestamps.');
  add('testng',['testng/junitreports/*.xml','testng-results.tsv'],['junit-xml','testng-tsv'],'The MiniPerf listener writes eight tab-separated fields and a final complete marker.');
  for(const id of ['nunit','xunit'])
    add(id,id==='nunit'?['results.trx','case-events.ndjson','TestResult.xml']:['results.trx','case-events.ndjson','xunit.xml'],
      ['trx','dotnet-ndjson',id==='nunit'?'nunit-xml':'xunit-xml','miniperf-capture'],
      id==='nunit'?'Use flat TRX, native host events or NUnit 3 XML with zoned start times. Capture files carry stream-only observations.':
        'Use flat TRX, native host events or xUnit v2 XML with a zoned assembly time. Cases share their assembly start. Capture files carry stream-only observations.');
  add('remote-jmeter',['kpi.jtl'],['jmeter-csv','jmeter-xml'],'Save a copy before bridge cleanup. Select by content.');
  for(const id of ['remote-pytest','remote-selenium'])
    add(id,['report.xml','cases.ndjson'],['junit-xml',id],'Choose the XML alone or the paired journal and report. Only remote-pytest records peak concurrency.');
  add('remote-playwright',['report.json','cases.ndjson'],['playwright-json','remote-playwright'],'Choose the final JSON alone or the paired journal with the original step reporting options.');
  add('remote-junit',['TEST-junit-jupiter.xml'],['junit-xml'],'The live bridge selects Jupiter only.');
  add('external',['stdout.log','stderr.log','capture.ndjson'],['miniperf-capture'],'Have the command write a capture file, or use a report in a known format. Exit status cannot establish per-request outcomes.');
  add('external-results-loader',['manifest JSON','functional LDJSON'],['manifest-v1','functional-ldjson'],'Input formats. A manifest combines completed worker reports.');
  add('phantom',['phout'],['phantom-phout'],'Replay only. Supply phantomFullLog for matching HTTP evidence.');
  for(const id of ['journey','sdk'])
    add(id,['maxoperf-kpis.ldjson','maxoperf-errors.ldjson','capture.ndjson','report.json'],['miniperf-ldjson','miniperf-capture','miniperf-report'],'Host aggregates, a capture file for raw SDK and stream-only observations, or a portable report exported from an earlier run (labels stay digests). Use errorsFile for the error stream. AI traces are separate.');
  add('monitoring',['monitor signals'],[],'Monitoring observations are separate from request samples.');
  return entries;
}
