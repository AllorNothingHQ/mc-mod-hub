// AoN Sign-In 2.2.0 in MC Mod Hub: a try is counted before the slow check (S-RATE-5), so requests that arrive
// together get 10 guesses, not one each. A try that says nothing about the password or code is given back.
// Every check uses its own client address, so the address cap (S-RATE-4) never decides the result.
// Run with Node 22.12+: npm test. Ports 27000-27799.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Database = require('better-sqlite3');
const { boot, newPassword, USER } = require('./helpers');

const BURST = 30;
const burst = (send) => Promise.all(Array.from({ length: BURST }, (_, i) => send(i)));

// At most 10 answers "wrong", at least one, and every other answer "too many tries".
function assertLimited(results) {
  const n = (status) => results.filter((r) => r.status === status).length;
  assert.ok(n(401) > 0 && n(401) <= 10, `${n(401)} of ${results.length} tries were checked, at most 10 may be`);
  assert.equal(n(429), results.length - n(401), results.map((r) => r.status).join(','));
}

test('tries that arrive together (S-RATE-5)', async (t) => {
  const s = await boot({ portBase: 27000, env: { TRUSTED_PROXIES: '127.0.0.1' } });
  t.after(() => s.stop());
  const from = (client) => (url, body) => s.api('POST', `/api/admin/${url}`, body, { headers: { origin: s.base, 'x-forwarded-for': client } });
  let current;

  await t.test('first login: at most 10 of 30 wrong codes are checked; refused new passwords are not counted', async () => {
    await s.waitForCode();
    const wrong = from('192.168.50.1');
    assertLimited(await burst(() => wrong('setup', { username: USER, code: 'AAAA-AAAA-AAAA-AAAA', password: 'x', repeat: 'x' })));
    const code = s.codes[s.codes.length - 1];
    const short = from('192.168.50.2');
    for (let i = 0; i < 12; i++) {
      const r = await short('setup', { username: USER, code, password: 'short', repeat: 'short' });
      assert.equal(r.status, 400, `try ${i + 1}: ${r.text}`);
    }
    current = await s.claim();
  });

  await t.test('sign-in: at most 10 of 30 wrong passwords are checked', async () => {
    const req = from('203.0.113.1');
    assertLimited(await burst(() => req('login', { username: USER, password: newPassword() })));
    assert.equal((await req('login', { username: USER, password: current })).status, 429);
  });

  await t.test('a fault gives the try back: 12 internal errors do not block the sign-in', async () => {
    // Without the session cookie: the session lookup would fail before the sign-in starts.
    const req = (url, body) => s.api('POST', `/api/admin/${url}`, body, { headers: { origin: s.base, 'x-forwarded-for': '203.0.113.4' }, jar: false });
    const db = new Database(path.join(s.dataDir, 'modhub.sqlite'));
    try {
      db.exec('ALTER TABLE users RENAME COLUMN role TO role_gone'); // the sign-in reads it after the try is counted
      for (let i = 0; i < 12; i++) assert.equal((await req('login', { username: USER, password: current })).status, 500, `try ${i + 1}`);
      db.exec('ALTER TABLE users RENAME COLUMN role_gone TO role');
    } finally { db.close(); }
    assert.equal((await req('login', { username: USER, password: current })).status, 200);
  });

  await t.test('password change: 12 right ones in a row all work; at most 10 of 30 wrong ones are checked', async () => {
    const right = from('203.0.113.2');
    for (let i = 0; i < 12; i++) {
      const next = newPassword();
      const r = await right('change-password', { currentPassword: current, newPassword: next });
      assert.equal(r.status, 200, `change ${i + 1}: ${r.text}`);
      current = next;
    }
    const wrong = from('203.0.113.3');
    assertLimited(await burst(() => wrong('change-password', { currentPassword: newPassword(), newPassword: newPassword() })));
  });
});
