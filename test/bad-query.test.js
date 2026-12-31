// A repeated or nested query parameter (?q=a&q=b, ?q[toString]=x) reaches a route as an array or object.
// It must never stop the server: these routes need no sign-in.
// Run with Node 22.12+: npm test. Ports 22000-22799. No test here calls a third-party site.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootOffline } = require('./helpers');

// Every case gets its own server, so one crash cannot hide the next.
const cases = [
  '/api/search?q=a&q=b',
  '/api/search?q[toString]=x',
  '/api/search?category=mods&category=skins',
  '/api/reviews?mod=a&mod=b',
  '/api/youtube?mod=a&mod=b',
  '/api/notices?limit[toString]=x',
];
for (const [i, url] of cases.entries()) {
  test(`GET ${url} is answered and the server keeps running`, async () => {
    const s = await bootOffline({ portBase: 22000 });
    try {
      const r = await fetch(s.base + url, { signal: AbortSignal.timeout(10000) }).catch((e) => e);
      assert.equal(r.status, 200, `case ${i}: ${r}\n${s.log}`);
      assert.equal((await fetch(s.base + '/healthz')).status, 200);
      assert.equal(s.proc.exitCode, null);
    } finally { s.stop(); }
  });
}

test('an unexpected error in an async route gives 500, not a stopped server', async () => {
  const { wrap } = require('../server/asyncRoute');
  const error = new Error('boom');
  let passed;
  await wrap(async () => { throw error; })({}, {}, (e) => { passed = e; });
  assert.equal(passed, error);
  for (const name of ['search', 'reviews', 'youtube', 'notices', 'mods']) {
    const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'routes', `${name}.js`), 'utf8');
    assert.ok(!/^router\..*, async \(/m.test(src), `${name}.js has an async route without wrap()`);
  }
});
