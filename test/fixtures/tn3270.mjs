import {once} from 'node:events';
import {createServer} from 'node:net';
import {rteScenario as session} from './jmeter-rte.mjs';

export function rteScenario(port) {
  const scenario=session(port);
  scenario['rte-protocol']='TN3270';
  // The RTE plugin calls model 2 "M2". The terminal sends "2" over Telnet.
  scenario['rte-config']['terminal-type']='IBM-3278-M2';
  return scenario;
}

const hex=value=>Buffer.from(value,'hex');
// Erase/Write, restore keyboard, EBCDIC text, insert cursor, IAC EOR.
const ready=hex('f5c2d9c5c1c4e813ffef');
const accepted=hex('f5c2c1c3c3c5d7e3c5c413ffef');
const handshake=[
  [hex('fffd18'),hex('fffb18')], // DO/WILL TERMINAL-TYPE
  [hex('fffa1801fff0'),Buffer.concat([hex('fffa1800'),Buffer.from('IBM-3278-2'),hex('fff0')])],
  [hex('fffd19fffb19fffd00fffb00'),hex('fffb19fffd19fffb00fffd00')], // EOR + BINARY, both directions
];

export async function terminalFixture() {
  let connections=0, enters=0, closed=0;
  const sockets=new Set();
  const server=createServer(socket=>{
    connections++; sockets.add(socket);
    let reply;
    socket.on('close',()=>{clearTimeout(reply);sockets.delete(socket);closed++;});
    socket.on('error',()=>{});
    let stage=0,pending=Buffer.alloc(0);
    socket.write(handshake[0][0]);
    socket.on('data',bytes=>{
      // Telnet replies can span TCP reads or arrive in one batch.
      pending=Buffer.concat([pending,bytes]);
      while(stage<handshake.length){
        const expected=handshake[stage][1];
        if(pending.length<expected.length)return;
        if(!pending.subarray(0,expected.length).equals(expected))return socket.destroy();
        pending=pending.subarray(expected.length);
        stage++;
        socket.write(stage===handshake.length?ready:handshake[stage][0]);
      }
      // ENTER AID, two cursor address bytes, IAC EOR. No modified fields.
      while(pending.length>=5){
        if(pending[0]!==0x7d||pending[3]!==0xff||pending[4]!==0xef)return socket.destroy();
        pending=pending.subarray(5);
        // RTE 3.3.1 installs its text listener after sending the AID. An
        // immediate loopback reply can finish drawing before that listener
        // exists. Model host processing latency for the response only.
        enters++;
        reply=setTimeout(()=>socket.write(accepted),100);
      }
    });
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  return {port:server.address().port,witness:()=>({connections,enters,closed}),
    close:async()=>{for(const socket of sockets) socket.destroy(); await new Promise(resolve=>server.close(resolve));}};
}
