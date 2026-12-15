// Run the bookstore and a small ServerAgent protocol fixture in the same process.
// Only the exact subscription in three-sources.yaml is supported.
import './server.mjs';
import {createServer} from 'node:net';

const disconnect = process.argv.includes('--disconnect');
createServer(socket => {
  let buffer = '', timer, stage = 0;
  const commands = ['test', 'interval:1', 'metrics:process.rss_bytes'];
  socket.setTimeout(30000, () => socket.destroy());
  socket.on('error', error => console.error(error.message));
  socket.on('close', () => clearInterval(timer));
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 1024) return socket.destroy();
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (line === 'exit') return socket.end();
      if (line !== commands[stage++]) return socket.destroy();
      if (line === 'test') socket.write('Yep\n');
      if (stage === commands.length) {
        timer = setInterval(() => {
          socket.write(process.memoryUsage.rss() + '\n');
          if (disconnect) {
            clearInterval(timer);
            socket.end();
          }
        }, 1000);
      }
    }
  });
}).listen(8790, '127.0.0.1', () => console.log('Monitoring peer ready on 127.0.0.1:8790'));
