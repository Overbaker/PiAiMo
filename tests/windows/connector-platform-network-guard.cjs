'use strict';
// A platform-only run has no reason to open TCP, TLS, HTTP, or a named pipe.
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
const http = require('node:http');
const https = require('node:https');
let rejected = 0;
const refuse = function () { rejected++; throw new Error('platform_suite_transport_forbidden'); };
net.connect = refuse;
net.createConnection = refuse;
net.createServer = refuse;
net.Socket.prototype.connect = refuse;
tls.connect = refuse;
http.request = refuse;
http.get = refuse;
https.request = refuse;
https.get = refuse;
globalThis.fetch = async function () { return refuse(); };
require('node:module').syncBuiltinESMExports();
process.on('exit', () => {
  if (process.env.AIMO_PLATFORM_NETWORK_REPORT) {
    fs.writeFileSync(process.env.AIMO_PLATFORM_NETWORK_REPORT + '.' + process.pid + '.json', JSON.stringify({ pid: process.pid, rejected, networkAllowed: false }));
  }
});
