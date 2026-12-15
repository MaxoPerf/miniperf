import {createServer} from 'node:net';
import {once} from 'node:events';

export function rteScenario(port) {
  return {protocol:'rte','rte-server':'127.0.0.1:'+port,'rte-protocol':'VT420',
    'rte-config':{ssl:'NONE','terminal-type':'VT420-7','connection-timeout':'4s'},requests:[
      {label:'Open','rte-action':'CONNECT','wait-for':{text:{regex:'READY',timeout:'2s'}}},
      {label:'Enter','rte-action':'SEND_INPUT',fields:[],'attention-key':'ENTER','wait-for':{text:{regex:'ACCEPTED',timeout:'2s'}}},
      {label:'Missing','rte-action':'SEND_INPUT',fields:[],'attention-key':'ENTER','wait-for':{text:{regex:'ABSENT',timeout:'300ms'}}},
      {label:'Close','rte-action':'DISCONNECT'},
    ]};
}

export function rteProjectionScenario() {
  const scenario=rteScenario(12345);
  const fields=[{'(4,5)':'x<'},{'(login)':'value'},{tabs:0,text:'tabs'}];
  scenario.requests=[{label:'Send','rte-action':'SEND_INPUT',fields,'attention-key':'ENTER',
    'wait-for':{sync:'1m0ms',cursor:{position:'4,5',timeout:'3s'},silent:'65ms',text:{regex:'hello<','search-area':'(1,2)-(3,4)'}},
    'extract-cursor-position':{varname:'cursor'},'extract-field-position':{varname:'field','base-position':'(1,2)','field-offset':0}}];
  return scenario;
}

export async function terminalFixture() {
  let connections=0, enters=0, closed=0;
  const sockets=new Set();
  const server=createServer(socket=>{
    connections++; sockets.add(socket);
    socket.on('close',()=>{sockets.delete(socket);closed++;});
    socket.on('error',()=>{});
    socket.write('READY\r\n');
    socket.on('data',bytes=>{
      for (const byte of bytes) {
        if (byte === 13) { enters++; socket.write('ACCEPTED\r\n'); }
      }
    });
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  return {port:server.address().port,witness:()=>({connections,enters,closed}),
    close:async()=>{for(const socket of sockets) socket.destroy(); await new Promise(resolve=>server.close(resolve));}};
}
