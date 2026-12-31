// Loaded into the test server with NODE_OPTIONS=--require. Replaces node-fetch and the DNS lookup, so the
// real routes and the real download code run without calling any site.
// FAKE_UPSTREAM names a JSON file: { "<url>": { json } | { jar: "<text>" } | { status } }. It is read at
// every call, so a test can change the answers. An unknown URL answers 404. Every URL is logged to
// FAKE_UPSTREAM + ".log".
const fs = require('node:fs');
const { Readable } = require('node:stream');
const { createRequire } = require('node:module');
const path = require('node:path');

const appRequire = createRequire(path.join(__dirname, '..', 'server', 'index.js'));
const real = appRequire('node-fetch');
const file = process.env.FAKE_UPSTREAM;

async function fakeFetch(url) {
  fs.appendFileSync(file + '.log', url + '\n');
  const answer = JSON.parse(fs.readFileSync(file, 'utf8'))[url];
  if (!answer) return new real.Response('not found', { status: 404 });
  if (answer.jar !== undefined) return new real.Response(Readable.from([Buffer.from(answer.jar)]), { status: 200 });
  return new real.Response(JSON.stringify(answer.json ?? {}), { status: answer.status || 200 });
}

require.cache[appRequire.resolve('node-fetch')].exports = Object.assign(fakeFetch, { Response: real.Response });
require('node:dns').promises.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
