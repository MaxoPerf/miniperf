#!/usr/bin/env node
const fs = require('node:fs');
const { join } = require('node:path');
const net = require('node:net');
const dir = process.env.ANDROID_FIXTURE_DIR;
const mode = process.env.ANDROID_FIXTURE_MODE;
const args = process.argv.slice(2);
const record = (event) =>
  fs.appendFileSync(
    join(dir, 'trace'),
    JSON.stringify({ event, args, pid: process.pid, home: process.env.ANDROID_HOME }) + '\n',
  );
if (args.length === 1 && args[0] === '-list-avds') {
  record('list');
  console.log('fixture_avd');
  process.exit(mode === 'bad-list' ? 1 : 0);
}
if (args[0] !== '-avd' || args[1] !== 'fixture_avd') process.exit(11);
record('launch');
console.log('emulator fixture running');
if (mode === 'exit-early') {
  console.error('fixture initialization failed');
  process.exit(17);
}
if (mode !== 'silent-console' && args.length === 4) {
  if (args[2] !== '-report-console' || !/^tcp:\d+$/.test(args[3])) process.exit(12);
  const channel = net.connect(Number(args[3].slice(4)), '127.0.0.1', () => channel.end('5588'));
  channel.on('error', () => process.exit(13));
}
process.on('SIGTERM', () => {
  record('term');
  if (mode !== 'stubborn') process.exit(0);
});
setInterval(() => {
  if (fs.existsSync(join(dir, 'crash'))) process.exit(18);
}, 25);
