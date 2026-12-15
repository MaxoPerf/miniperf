// The few server parts of RFC 6455 the WebSocket step tests need: unfragmented
// text frames and the close handshake. Node ships a client, not a server.
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';

export function websocketPeers(server,handler){
  const clients=new Set();
  server.on('upgrade',(req,stream)=>{
    stream.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+
      createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')+'\r\n\r\n');
    const socket=new EventEmitter();
    let closing=false,rest=Buffer.alloc(0);
    function frame(opcode,payload){
      const size=payload.length;
      const head=size<126?Buffer.from([128|opcode,size]):Buffer.from([128|opcode,126,size>>8,size&255]);
      stream.write(Buffer.concat([head,payload]));
    }
    socket.send=text=>frame(1,Buffer.from(text));
    socket.close=(code,reason='')=>{
      closing=true;
      frame(8,Buffer.concat([Buffer.from([code>>8,code&255]),Buffer.from(reason)]));
    };
    socket.terminate=()=>stream.destroy();
    stream.on('data',chunk=>{
      rest=Buffer.concat([rest,chunk]);
      // Client frames are masked. Test messages are shorter than 64 KiB.
      while(rest.length>=6){
        const short=rest[1]&127,start=short===126?4:2,size=short===126?rest.readUInt16BE(2):short;
        if(rest.length<start+4+size)return;
        const mask=rest.subarray(start,start+4),opcode=rest[0]&15;
        const payload=Buffer.from(rest.subarray(start+4,start+4+size).map((byte,i)=>byte^mask[i%4]));
        rest=rest.subarray(start+4+size);
        if(opcode===1)socket.emit('message',payload.toString());
        else if(opcode===8){
          if(!closing)frame(8,payload);
          stream.end();
        }
      }
    });
    stream.on('error',()=>stream.destroy());
    stream.on('close',()=>clients.delete(socket));
    clients.add(socket);
    handler(socket,req);
  });
  return clients;
}
