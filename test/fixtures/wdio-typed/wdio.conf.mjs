import { addProperty } from '@wdio/junit-reporter';
import { EventEmitter } from 'node:events';
import { appendFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';

const record = entry => appendFileSync(join(process.env.CASE_OUTPUT,'authored.ndjson'), JSON.stringify(entry) + '\n');

class CaseReporter extends EventEmitter {
  isSynchronised = true;
  constructor() {
    super();
    for (const event of ['test:start','test:pass','test:fail']) {
      this.on(event, test => record({event, uid:test.uid, title:test.title, errorType:test.error?.type}));
    }
  }
}

export const config = {
  runner:'local', hostname:'127.0.0.1', port:Number(process.env.CASE_DRIVER_PORT), path:'/',
  specs:['./case.cjs'], maxInstances:1, framework:'mocha',
  capabilities:[{browserName:'chrome','goog:chromeOptions':{binary:process.env.MINIPERF_TEST_CHROME,
    args:['--headless=new','--no-sandbox','--disable-dev-shm-usage']}}],
  logLevel:'error',
  reporters:[
    ['junit',{outputDir:process.env.MINIPERF_REPORT_DIR, outputFileFormat:()=>'cases.xml', classNameFormat:()=>'authored'}],
    [CaseReporter,{}],
  ],
  beforeTest(test) { record({hook:'beforeTest', title:test.title}); },
  afterTest:[function(test, context, result) {
    const nativeId=context.test.id;
    addProperty('authored.case',nativeId);
    record({hook:'afterTest',title:test.title,nativeId,errorClass:result.error?.constructor?.name,passed:result.passed});
  }],
  onComplete() { copyFileSync(join(process.env.MINIPERF_REPORT_DIR,'cases.xml'),join(process.env.CASE_OUTPUT,'cases.xml')); },
};
