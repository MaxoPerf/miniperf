#!/usr/bin/env node
const fs = require('node:fs');
const { join } = require('node:path');
const dir = process.env.ANDROID_FIXTURE_DIR;
const args = process.argv.slice(2);
const marker = join(dir, 'first-probe');
fs.appendFileSync(
  join(dir, 'trace'),
  JSON.stringify({
    event: 'probe',
    args,
    pid: process.pid,
    serial: process.env.ANDROID_SERIAL,
    home: process.env.ANDROID_HOME,
  }) + '\n',
);
if (args.join(' ') !== 'shell getprop sys.boot_completed') process.exit(14);
if (process.env.ANDROID_FIXTURE_MODE === 'hang-adb') setInterval(() => {}, 1000);
else if (process.env.ANDROID_FIXTURE_MODE === 'retry' && !fs.existsSync(marker)) {
  fs.writeFileSync(marker, '');
  process.exit(1);
} else console.log('1');
