// Installing and updating files in the mods folder: an update must fit the loader and Minecraft version of
// the installed file, and no jar is lost. Small fake jars in a temp folder; no site is called.
// Run with Node 22.12+: npm test. Ports 23000-23799.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { bootOffline, fakeJar } = require('./helpers');
const { sha1Hex, curseforgeFingerprint } = require('../server/services/hashing');

const MR = 'https://api.modrinth.com/v2';
const CF = 'https://api.curseforge.com/v1';
const OLD = fakeJar('old file');
const NEW = fakeJar('new file');

let s;
test.before(async () => {
  s = await bootOffline({ portBase: 23000 });
  await s.claim();
  await s.api('POST', '/api/admin/settings', { enable_mods_folder: '1', enable_modrinth: '1', enable_curseforge: '1', curseforge_api_key: 'test' });
});
test.after(() => { s.stop(); });
test.beforeEach(() => {
  for (const f of fs.readdirSync(s.modsDir)) fs.unlinkSync(path.join(s.modsDir, f));
});

const put = (name, text = OLD) => fs.writeFileSync(path.join(s.modsDir, name), text);
const read = (name) => fs.readFileSync(path.join(s.modsDir, name), 'latin1');
const files = () => fs.readdirSync(s.modsDir).sort();

// ---- which file is offered as the update ----

function mrVersion(number, day, loaders, gameVersions, extra = {}) {
  const filename = `demo-${loaders[0]}-${number}.jar`;
  return {
    id: `id-${number}-${loaders[0]}`, project_id: 'demo', name: number, version_number: number, loaders, game_versions: gameVersions,
    date_published: `2026-01-${day}T00:00:00Z`, files: [{ primary: true, filename, url: `https://cdn.modrinth.com/${filename}`, hashes: {} }], ...extra,
  };
}

async function scanModrinth(installed, versions) {
  put('demo.jar');
  installed.files[0].hashes.sha1 = sha1Hex(Buffer.from(OLD));
  s.upstream({
    [`${MR}/version_files`]: { json: { [sha1Hex(Buffer.from(OLD))]: installed } },
    [`${MR}/projects?ids=${encodeURIComponent('["demo"]')}`]: { json: [{ id: 'demo', slug: 'demo', title: 'Demo' }] },
    [`${MR}/project/demo/version`]: versions ? { json: versions } : { status: 500 },
  });
  const r = await s.api('GET', '/api/mods/installed');
  assert.equal(r.status, 200, r.text);
  return r.json.items[0];
}

test('Modrinth update: other loaders and other Minecraft versions are skipped', async () => {
  const installed = mrVersion('1.0', '01', ['fabric'], ['1.20', '1.20.1']);
  const item = await scanModrinth(installed, [
    mrVersion('4.0', '05', ['neoforge'], ['1.20', '1.20.1']),
    mrVersion('3.0', '04', ['fabric'], ['1.21']),
    mrVersion('2.5', '03', ['fabric'], ['1.20.1']), // the server may run 1.20
    mrVersion('2.0', '02', ['quilt', 'fabric'], ['1.20', '1.20.1', '1.20.2']),
    installed,
  ]);
  assert.equal(item.updateDownloadUrl, 'https://cdn.modrinth.com/demo-quilt-2.0.jar');
  assert.equal(item.latestVersion, '2.0');
  assert.equal(item.upToDate, false);
  assert.deepEqual(item.newestOther, { version: '4.0', loaders: ['neoforge'], gameVersions: ['1.20', '1.20.1'] });
});

test('Modrinth update: nothing is offered when only other loaders got newer files', async () => {
  const installed = mrVersion('1.0', '02', ['fabric'], ['1.20.1']);
  const item = await scanModrinth(installed, [mrVersion('2.0', '03', ['neoforge'], ['1.20.1']), installed, mrVersion('0.9', '01', ['fabric'], ['1.20.1'])]);
  assert.equal(item.updateDownloadUrl, null);
  assert.equal(item.upToDate, true);
  assert.equal(item.latestVersion, '1.0');
  assert.equal(item.newestOther.version, '2.0');
});

test('Modrinth update: never an older file, also when the installed version is no longer listed', async () => {
  const item = await scanModrinth(mrVersion('1.0', '02', ['fabric'], ['1.20.1']), [mrVersion('0.9', '01', ['fabric'], ['1.20.1'])]);
  assert.equal(item.updateDownloadUrl, null);
});

test('Modrinth update: no verdict for a second file of a version, or when the list cannot be read', async () => {
  const installed = mrVersion('1.0', '01', ['fabric', 'forge'], ['1.20.1']);
  const next = mrVersion('2.0', '02', ['fabric', 'forge'], ['1.20.1']);
  installed.files.push({ primary: false, filename: 'demo-forge.jar', url: 'x', hashes: { sha1: sha1Hex(Buffer.from(OLD)) } });
  const list = [next, { ...installed }];
  put('demo.jar');
  s.upstream({
    [`${MR}/version_files`]: { json: { [sha1Hex(Buffer.from(OLD))]: installed } },
    [`${MR}/project/demo/version`]: { json: list },
  });
  const second = (await s.api('GET', '/api/mods/installed')).json.items[0];
  assert.equal(second.updateDownloadUrl, null);
  assert.equal(second.upToDate, null);
  const unread = await scanModrinth(mrVersion('1.0', '01', ['fabric'], ['1.20.1']), null);
  assert.equal(unread.updateDownloadUrl, null);
  assert.equal(unread.upToDate, null);
});

const cfFile = (id, day, gameVersions) => ({
  id, displayName: `Demo ${id}`, fileName: `demo-${id}.jar`, fileDate: `2026-01-${day}T00:00:00Z`, gameVersions,
  downloadUrl: `https://edge.forgecdn.net/demo-${id}.jar`,
});
async function scanCurseforge(installed, latestFiles) {
  put('demo.jar');
  const fp = curseforgeFingerprint(Buffer.from(OLD));
  s.upstream({
    [`${MR}/version_files`]: { json: {} },
    [`${CF}/mods/fingerprints`]: { json: { data: { exactMatches: [{ id: 7, file: { ...installed, fileFingerprint: fp }, latestFiles }] } } },
  });
  const r = await s.api('GET', '/api/mods/installed');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.items[0].source, 'curseforge', r.text);
  return r.json.items[0];
}

test('CurseForge update: same loader and Minecraft version, newest by date', async () => {
  const installed = cfFile(1, '01', ['1.20.1', 'Fabric', 'Client', 'Java 17']);
  const item = await scanCurseforge(installed, [
    cfFile(5, '05', ['1.20.1', 'NeoForge']), cfFile(4, '04', ['1.21', 'Fabric']),
    cfFile(2, '02', ['Fabric', '1.20.1']), cfFile(3, '03', ['Fabric', '1.20.1', 'Java 21']), installed,
  ]);
  assert.equal(item.updateDownloadUrl, 'https://edge.forgecdn.net/demo-3.jar');
  assert.equal(item.upToDate, false);
  assert.deepEqual(item.newestOther, { version: 'Demo 5', loaders: ['NeoForge'], gameVersions: ['1.20.1'] });
});

test('CurseForge update: no fitting file, or a file without loader information, is not offered', async () => {
  const installed = cfFile(1, '01', ['1.20.1', 'Fabric']);
  const listed = await scanCurseforge(installed, [cfFile(5, '05', ['1.20.1', 'NeoForge']), installed]);
  assert.equal(listed.updateDownloadUrl, null);
  assert.equal(listed.upToDate, true);
  // CurseForge sends only some of the files: without the installed one in the list there is no verdict.
  const unlisted = await scanCurseforge(installed, [cfFile(5, '05', ['1.20.1'])]);
  assert.equal(unlisted.updateDownloadUrl, null);
  assert.equal(unlisted.upToDate, null);
  const noLoader = await scanCurseforge(cfFile(1, '01', ['1.20.1']), [cfFile(5, '05', ['1.20.1', 'NeoForge'])]);
  assert.equal(noLoader.updateDownloadUrl, null);
});

// ---- the old jar is kept ----

const jarUrl = 'https://cdn.modrinth.com/new.jar';
const update = (oldFilename, newFilename) => s.api('POST', '/api/mods/update', { oldFilename, newFilename, downloadUrl: jarUrl });

test('update to another file name keeps the old jar under a name no loader reads', async () => {
  put('demo-1.jar');
  s.upstream({ [jarUrl]: { jar: NEW } });
  const r = await update('demo-1.jar', 'demo-2.jar');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { ok: true, filename: 'demo-2.jar', kept: ['demo-1.jar.old'] });
  assert.deepEqual(files(), ['demo-1.jar.old', 'demo-2.jar']);
  assert.equal(read('demo-1.jar.old'), OLD);
  assert.equal(read('demo-2.jar'), NEW);
});

test('update with the same file name keeps the old jar, and an earlier kept file stays', async () => {
  put('demo.jar');
  put('demo.jar.old', 'first');
  s.upstream({ [jarUrl]: { jar: NEW } });
  const r = await update('demo.jar', 'demo.jar');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(files(), ['demo.jar', 'demo.jar.old', 'demo.jar.old2']);
  assert.equal(read('demo.jar'), NEW);
  assert.equal(read('demo.jar.old'), 'first');
  assert.equal(read('demo.jar.old2'), OLD);
});

test('update onto the name of a third jar keeps that jar too', async () => {
  put('demo-1.jar');
  put('demo-2.jar', fakeJar('third'));
  s.upstream({ [jarUrl]: { jar: NEW } });
  assert.equal((await update('demo-1.jar', 'demo-2.jar')).status, 200);
  assert.deepEqual(files(), ['demo-1.jar.old', 'demo-2.jar', 'demo-2.jar.old']);
  assert.equal(read('demo-2.jar.old'), fakeJar('third'));
});

test('a failed download or a file that is no jar changes nothing', async () => {
  put('demo.jar');
  for (const answer of [{ status: 500 }, { jar: 'this text is long enough but it is not a zip file' }]) {
    s.upstream({ [jarUrl]: answer });
    assert.equal((await update('demo.jar', 'demo.jar')).status, 500);
    assert.deepEqual(files(), ['demo.jar']);
    assert.equal(read('demo.jar'), OLD);
  }
});

test('an old name with a folder part never removes the new file', async () => {
  put('demo.jar');
  s.upstream({ [jarUrl]: { jar: NEW } });
  assert.equal((await update('x/demo.jar', 'demo.jar')).status, 200);
  assert.equal(read('demo.jar'), NEW);
  assert.equal(read('demo.jar.old'), OLD);
});

// ---- install ----

const install = (body) => s.api('POST', '/api/mods/install', body);

test('install: asks before it replaces a jar with the same name, and keeps the replaced one', async () => {
  put('demo.jar');
  s.upstream({ [jarUrl]: { jar: NEW } });
  const body = { source: 'curseforge', downloadUrl: jarUrl, filename: 'demo.jar' };
  const before = s.requested().length;
  const asked = await install(body);
  assert.equal(asked.status, 409, asked.text);
  assert.equal(asked.json.exists, true);
  assert.equal(asked.json.filename, 'demo.jar');
  assert.equal(s.requested().length, before, 'nothing is downloaded before the answer');
  assert.equal(read('demo.jar'), OLD);
  assert.deepEqual(files(), ['demo.jar']);

  const done = await install({ ...body, replace: true });
  assert.equal(done.status, 200, done.text);
  assert.equal(read('demo.jar'), NEW);
  assert.equal(read('demo.jar.old'), OLD);
});

test('Modrinth install: asks for the loader and Minecraft version, then takes the newest file for them', async () => {
  const versions = [
    mrVersion('3.0', '03', ['neoforge'], ['1.21.1']),
    mrVersion('2.0', '02', ['fabric'], ['1.20.1', '1.20.4']),
    mrVersion('1.0', '01', ['fabric'], ['1.20.1', '1.9']),
  ];
  s.upstream({ [`${MR}/project/demo/version`]: { json: versions }, 'https://cdn.modrinth.com/demo-fabric-2.0.jar': { jar: NEW } });
  const asked = await install({ source: 'modrinth', slug: 'demo' });
  assert.equal(asked.status, 409, asked.text);
  assert.deepEqual(asked.json.choices, [
    { loader: 'neoforge', gameVersions: ['1.21.1'] },
    { loader: 'fabric', gameVersions: ['1.20.4', '1.20.1', '1.9'] },
  ]);
  assert.deepEqual(files(), []);
  const none = await install({ source: 'modrinth', slug: 'demo', loader: 'neoforge', gameVersion: '1.20.1' });
  assert.equal(none.status, 404);
  const done = await install({ source: 'modrinth', slug: 'demo', loader: 'fabric', gameVersion: '1.20.1' });
  assert.equal(done.status, 200, done.text);
  assert.deepEqual(files(), ['demo-fabric-2.0.jar']);
});

test('Modrinth install: no question when the project has one loader and one Minecraft version', async () => {
  s.upstream({ [`${MR}/project/demo/version`]: { json: [mrVersion('1.0', '01', ['fabric'], ['1.20.1'])] }, 'https://cdn.modrinth.com/demo-fabric-1.0.jar': { jar: NEW } });
  assert.equal((await install({ source: 'modrinth', slug: 'demo' })).status, 200);
  assert.deepEqual(files(), ['demo-fabric-1.0.jar']);
});

// Runs installToServer() of the page with a stand-in for the page parts it uses.
async function runInstallButton({ result, answers, confirmed = false }) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const grab = (start) => {
    const a = src.indexOf(start);
    assert.ok(a >= 0, start);
    return src.slice(a, src.indexOf('\n}\n', a) + 3);
  };
  const status = { textContent: '', innerHTML: '', style: {} };
  const sent = [];
  const asked = [];
  const env = {
    currentResult: result,
    document: { getElementById: () => status },
    confirm: (text) => { asked.push(text); return confirmed; },
    fetch: async (url, options) => {
      sent.push(JSON.parse(options.body));
      const [code, body] = answers.shift();
      return { ok: code === 200, status: code, json: async () => body };
    },
  };
  const code = grab('function escapeHtml(') + grab('function installChoiceHtml(') + grab('async function installToServer(') + 'return installToServer;';
  await new Function(...Object.keys(env), code)(...Object.values(env))();
  return { status, sent, asked };
}

test('page: a jar with the same name is replaced only after a yes', async () => {
  const result = { source: 'curseforge', downloadUrl: 'https://x/demo.jar', downloadFilename: 'demo.jar' };
  const exists = [409, { error: 'exists', exists: true, filename: 'demo.jar' }];
  const no = await runInstallButton({ result, answers: [exists] });
  assert.equal(no.sent.length, 1);
  assert.match(no.asked[0], /demo\.jar/);
  assert.match(no.status.textContent, /Not installed/);
  const yes = await runInstallButton({ result, answers: [exists, [200, { ok: true, filename: 'demo.jar' }]], confirmed: true });
  assert.equal(yes.sent[1].replace, true);
  assert.match(yes.status.textContent, /Installed as demo\.jar/);
});

test('page: the loader and Minecraft version choice is shown, with escaped names', async () => {
  const r = await runInstallButton({
    result: { source: 'modrinth', slug: 'demo' },
    answers: [[409, { error: 'choose', choices: [{ loader: 'fabric', gameVersions: ['1.20.1', '"><b>'] }] }]],
  });
  assert.match(r.status.innerHTML, /<optgroup label="fabric">/);
  assert.match(r.status.innerHTML, /data-version="1\.20\.1"/);
  assert.ok(!r.status.innerHTML.includes('<b>'));
});

test('Modrinth install: a slug cannot point the request at another address of the API', async () => {
  s.upstream({});
  const before = s.requested().length;
  for (const slug of ['..', '../user/x', 'demo/../../user', 'demo?x=1', 'demo#', '%2e%2e', { a: 1 }]) {
    const r = await install({ source: 'modrinth', slug, loader: 'fabric', gameVersion: '1.20.1' });
    assert.equal(r.status, 404, `${JSON.stringify(slug)}: ${r.text}`);
  }
  assert.equal(s.requested().length, before, 'no request is sent for a slug that is not one');
});
