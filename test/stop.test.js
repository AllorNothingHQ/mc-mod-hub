// Stopping the container. In the image the server is process 1, and Linux drops a stop signal that
// process 1 does not handle, so Docker had to kill the app after its wait time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { once } = require('node:events');
const { boot, sleep } = require('./helpers');

const PORTS = 26000;
// Windows has no stop signals: kill() ends the process at once there.
const skip = process.platform === 'win32';

// Sends the signal and returns how the process ended and how long it took.
async function stopWith(s, signal) {
  const start = Date.now();
  const ended = once(s.proc, 'exit');
  s.proc.kill(signal);
  const [code, sig] = await Promise.race([ended, sleep(9000).then(() => ['still running', null])]);
  return { code, sig, ms: Date.now() - start };
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`${signal}: the server exits by itself and closes the database`, { skip }, async () => {
    const s = await boot({ portBase: PORTS });
    try {
      const r = await stopWith(s, signal);
      assert.equal(r.sig, null, 'ended by its own exit, not by the signal');
      assert.equal(r.code, 0, s.log);
      assert.ok(r.ms < 3000, `took ${r.ms} ms`);
      // SQLite removes the write-ahead log when the last connection closes properly.
      assert.equal(fs.existsSync(path.join(s.dataDir, 'modhub.sqlite-wal')), false);
    } finally { s.proc.kill('SIGKILL'); }
  });
}

test('a client that never finishes its request cannot hold up the stop', { skip }, async () => {
  const s = await boot({ portBase: PORTS });
  const c = net.connect(s.port, '127.0.0.1');
  c.on('error', () => {});
  try {
    await once(c, 'connect');
    c.write('POST /api/admin/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{');
    await sleep(300);
    const r = await stopWith(s, 'SIGTERM');
    assert.equal(r.sig, null);
    assert.equal(r.code, 0, s.log);
    assert.ok(r.ms < 8000, `took ${r.ms} ms; Docker waits 10 seconds`);
    assert.equal(fs.existsSync(path.join(s.dataDir, 'modhub.sqlite-wal')), false);
  } finally { c.destroy(); s.proc.kill('SIGKILL'); }
});
