'use strict';
const dgram = require('node:dgram');

// UE's UDP echo test is only used to finish the lobby's region check.
function createQosServer(port = 3552) {
  const socket = dgram.createSocket('udp4');
  socket.on('message', (data, remote) => {
    if (remote.address === '127.0.0.1' && data.length <= 2048) socket.send(data, remote.port, remote.address);
  });
  socket.on('error', error => { console.error('Local QoS: ' + error.message); socket.close(); });
  socket.bind(port, '127.0.0.1');
  return socket;
}
module.exports = { createQosServer };
