// Loaded by every Node program of the CI (NODE_OPTIONS): a connection to a listed source goes to server.mjs instead.
// npm, Playwright's installer, GitHub's setup actions and MiniPerf itself need no setting of their own this way.
const net = require('node:net');
const tls = require('node:tls');
const {port, hosts} = require('./sources.json');
const sources = new Set(hosts), connect = tls.connect;

tls.connect = function (...args) {
  const options = typeof args[0] === 'object' ? args[0] : {port: args[0], host: args[1]};
  if (options.socket || options.path || Number(options.port) !== 443 || !sources.has(options.servername || options.host || options.hostname)) return connect.apply(this, args);
  // Playwright connects to an address and gives the name only as `servername`.
  // server.mjs reads the source from the Host header. It speaks HTTP/1.1 without TLS, so this only has to look like TLS.
  const socket = net.connect({port, host: '127.0.0.1'});
  Object.assign(socket, {encrypted: true, authorized: true, alpnProtocol: 'http/1.1', getPeerCertificate: () => ({}), getSession: () => undefined, isSessionReused: () => false, setServername() {}});
  socket.once('connect', () => { socket.emit('secure'); socket.emit('secureConnect'); });
  const done = args.find(arg => typeof arg === 'function');
  if (done) socket.once('secureConnect', done);
  return socket;
};
