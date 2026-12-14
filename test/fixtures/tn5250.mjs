import {once} from 'node:events';
import {createServer} from 'node:net';
import {rteScenario as session} from './jmeter-rte.mjs';

const model = 'IBM-3179-2';

export function rteScenario(port) {
  const scenario = session(port);
  scenario['rte-protocol'] = 'TN5250';
  scenario['rte-config']['terminal-type'] = model;
  return scenario;
}

// Only the unformatted 24x80 screens used by this test. All text is EBCDIC 037.
function screen(text) {
  const record = Buffer.from([
    0, 0, 0x12, 0xa0, 0, 0, 4, 0, 0, 3, // GDS header, Put/Get
    4, 0x40,                             // Clear Unit
    4, 0x11, 0, 0, 0x11, 1, 1, ...text, // Write to Display, address (1,1)
    4, 0x52, 0, 8,                       // Read MDT Fields, unlock keyboard
    0xff, 0xef,                          // Telnet IAC EOR
  ]);
  record.writeUInt16BE(record.length - 2);
  return record;
}

const ready = screen([0xd9, 0xc5, 0xc1, 0xc4, 0xe8]);
const accepted = screen([0xc1, 0xc3, 0xc3, 0xc5, 0xd7, 0xe3, 0xc5, 0xc4]);

// Negotiate terminal type, end-of-record and binary in both directions.
// Match the pinned xtn5250 client's replies before showing the first screen.
const options = Buffer.from('fffd19fffb19fffd00fffb00', 'hex');
const enter = Buffer.from('000d12a00000040000000101f1ffef', 'hex'); // cursor (1,1), Enter AID, EOR
const exchanges = [
  [Buffer.from('fffb18','hex'), Buffer.from('fffa1801fff0','hex')], // WILL terminal type → SEND
  [Buffer.from('\xff\xfa\x18\x00' + model + '\xff\xf0', 'latin1'), options],
  [Buffer.from('fffb19fffd19fffb00fffd00','hex'), ready],
  [enter, accepted],
  [enter, accepted], // Missing waits for ABSENT and must time out.
];

export async function terminalFixture() {
  let connections = 0, enters = 0, closed = 0;
  const sockets = new Set();
  const server = createServer(socket => {
    connections++;
    sockets.add(socket);
    socket.on('close', () => { sockets.delete(socket); closed++; });
    socket.on('error', () => socket.destroy());
    socket.write(Buffer.from('fffd18', 'hex')); // DO terminal type
    let step = 0, offset = 0;
    socket.on('data', chunk => {
      // TCP may split the GDS header, cursor, AID and EOR across separate reads.
      for (const byte of chunk) {
        if (step === exchanges.length) return socket.destroy();
        const [expected, reply] = exchanges[step];
        if (byte !== expected[offset++]) return socket.destroy();
        if (offset !== expected.length) continue;
        if (expected === enter) enters++;
        offset = 0;
        step++;
        socket.write(reply);
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: server.address().port,
    witness: () => ({connections, enters, closed}),
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
