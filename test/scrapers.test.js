// Every site scraper, run on a small page in that site's own markup. The scrapers depend on cheerio and
// the parser packages under it, and no other test reads HTML, so this is the check for updating them.
const test = require('node:test');
const assert = require('node:assert/strict');

// The scrapers take fetchHtml from this module when they load, so replace it before loading them.
const scrapeUtils = require('../server/services/scrapeUtils');
let page = '';
let requested = '';
scrapeUtils.fetchHtml = async (url) => { requested = url; return page; };

const load = (name) => require(`../server/services/${name}`);

// Checks the fields that come out of the page; the rest are constants.
function assertItem(item, expected) {
  const got = Object.fromEntries(Object.keys(expected).map((k) => [k, item[k]]));
  assert.deepEqual(got, expected);
}

test('betterbedrock: hashed class names, proxied icon, keyword filter', async () => {
  page = `<div class="grid-download-card_ab12__container">
      <img class="x thumbnail_9f" src="/_next/image?url=https%3A%2F%2Fcdn.example%2Fa.png&amp;w=64">
      <a href="/other/1">skip</a><a href="/project/ruby-tools"><h3 class="c_titleText__1"> Ruby &amp; Tools \u{1F48E} </h3></a>
      <span class="c__author_2">Alex</span><div class="c__tags_3"><i>Weapons</i></div></div>
    <div class="grid-download-card_ab12__container"><a href="/project/no-title">x</a></div>
    <div class="grid-download-card_ab12__header"><h3 class="c_titleText__1">Ruby header</h3></div>`;
  const items = await load('betterbedrock').search('ruby');
  assert.equal(items.length, 1);
  assertItem(items[0], {
    title: 'Ruby & Tools \u{1F48E}', id: '/project/ruby-tools', author: 'Alex', description: 'Weapons',
    icon: 'https://cdn.example/a.png', pageUrl: 'https://betterbedrock.com/project/ruby-tools',
  });
  assert.deepEqual(await load('betterbedrock').search('nothing-like-this'), []);
});

test('mcpedude: article cards, search and latest', async () => {
  // Unclosed <p> and <img> on purpose: real pages are not clean.
  page = `<main><article><div class="post-thumb-img-content"><img src="https://i.example/1.png"></div>
      <h2 class="entry-title"><a href="https://mcpedude.com/one/">One Addon</a></h2>
      <div class="entry-meta"><span class="published">March 3, 2026 UTC</span><span class="cat-links"><a>Addons</a><a>Other</a></span></div>
      <div class="ast-excerpt-container"><p>First text<p>Second text</div></article>
    <article><h2 class="entry-title"><a href="https://mcpedude.com/two/">Two</a></h2></article>
    <article><h2 class="entry-title">No link</h2></article></main>`;
  const items = await load('mcpedude').search('a b');
  assert.equal(requested, 'https://mcpedude.com/?s=a%20b');
  assert.equal(items.length, 2);
  assertItem(items[0], {
    title: 'One Addon', pageUrl: 'https://mcpedude.com/one/', description: 'First text',
    icon: 'https://i.example/1.png', categories: ['Addons'], createdAt: '2026-03-03T00:00:00.000Z',
  });
  assertItem(items[1], { title: 'Two', description: null, icon: null, categories: [], createdAt: null });
  assert.equal((await load('mcpedude').getLatest(1)).length, 1);
});

test('mcreator: download count is the text node after the icon', async () => {
  page = `<div class="modicon"><a href="/modification/7/magic"><img src="//img.example/m.png"></a>
      <div class="caption">Magic Mod</div>
      <div><span class="fmv">26.2, 26.1.2</span><span class="dlcount"></span> 1,234 <b>99</b></div></div>
    <div class="modicon"><a href="/user/1">x</a><div class="caption">No link</div></div>`;
  const items = await load('mcreator').search('magic');
  assert.equal(items.length, 1);
  assertItem(items[0], {
    title: 'Magic Mod', pageUrl: 'https://mcreator.net/modification/7/magic', downloads: 1234,
    icon: 'https://img.example/m.png', gameVersions: ['26.2', '26.1.2'],
  });
});

test('minecraftskins: first link that is a skin page', async () => {
  page = `<div class="card"><a href="/category/mobs">Mobs</a><a href="/static/x">s</a><a href="/blue-knight">
      <img class="skin-image" src="/img/k.png"></a><span class="card-title">Blue Knight</span></div>
    <div class="card"><a href="https://ads.example/">ad</a><span class="card-title">Ad</span></div>`;
  const items = await load('minecraftskins').search('Mobs');
  assert.equal(requested, 'https://www.minecraftskins.net/category/mobs');
  assert.equal(items.length, 1);
  assertItem(items[0], {
    title: 'Blue Knight', id: 'blue-knight', icon: 'https://www.minecraftskins.net/img/k.png',
    pageUrl: 'https://www.minecraftskins.net/blue-knight',
  });
});

test('9minecraft: versions from the title, edition from the card class', async () => {
  page = `<div class="result-card category-minecraft-mods"><div class="card-thumbnail"><img src="https://i.example/s.png"></div>
      <h3 class="card-title"><a href="https://www.9minecraft.net/sodium/">Sodium Mod (26.2, 1.20.1) &#8211; Fast</a></h3>
      <div class="excerpt">Get <b>higher</b> FPS</div></div>
    <div class="result-card tag-pe"><h3 class="card-title"><a href="https://www.9minecraft.net/pe/">Pocket Map</a></h3></div>`;
  const items = await load('ninemc').search('sodium');
  assert.equal(items.length, 2);
  assertItem(items[0], {
    title: 'Sodium Mod (26.2, 1.20.1) \u2013 Fast', description: 'Get higher FPS', icon: 'https://i.example/s.png',
    categories: ['mod'], edition: 'java', gameVersions: ['26.2', '1.20.1'],
  });
  assertItem(items[1], { title: 'Pocket Map', categories: [], edition: 'bedrock', gameVersions: [] });
  assert.equal((await load('ninemc').getLatest(1)).length, 1);
});

test('planetminecraft: download count is the span after the icon', async () => {
  page = `<ul><li class="resource r-data" data-id="55"><div class="r-preview"><img src="/files/p.png"></div>
      <a class="r-title" href="/mod/castle/">Castle Mod</a><div class="r-subject">Minecraft 1.21.5 Functional Mod</div>
      <div class="r-stats"><i class="views"></i><span>9k</span><i class="get_app"></i><span>1.1k</span><span>7</span></div>
      <div class="contributed"><a class="activity_name">Steve</a></div></li>
    <li class="resource"><a class="r-title" href="/ad/">Ad</a></li></ul>`;
  const items = await load('planetminecraft').search('castle');
  assert.equal(items.length, 1);
  assertItem(items[0], {
    title: 'Castle Mod', id: '55', downloads: 1100, author: 'Steve', description: 'Minecraft 1.21.5 Functional Mod',
    icon: 'https://www.planetminecraft.com/files/p.png', pageUrl: 'https://www.planetminecraft.com/mod/castle/',
    edition: 'java', gameVersions: ['1.21.5'],
  });
});

test('tlmods: view count is read from the parent of the icon', async () => {
  page = `<div class="main__card"><img class="card__img" src="https://i.example/t.png">
      <a class="card__header" href="/en/jei/">JEI</a><p class="card__info">Item list</p>
      <div><span class="icon-views"></span> 3.6 k </div></div>
    <div class="main__card"><span class="card__header">No link</span></div>`;
  const items = await load('tlmods').search('jei', 20, 'maps');
  assert.equal(requested, 'https://tlmods.org/en/maps/?search=jei');
  assert.equal(items.length, 1);
  assertItem(items[0], {
    title: 'JEI', downloads: 3600, description: 'Item list', icon: 'https://i.example/t.png',
    pageUrl: 'https://tlmods.org/en/jei/',
  });
});

test('a very deeply nested page cannot break the parser packages (domutils alerts of 2026-12)', () => {
  const { version } = require('../node_modules/domutils/package.json');
  const [major, minor] = version.split('.').map(Number);
  assert.ok(major > 4 || (major === 4 && minor >= 1), `domutils ${version} has open security alerts, 4.1.0 fixes them`);
  const depth = 20000;
  const $ = require('../server/services/html').load(`<div class="card">${'<b>'.repeat(depth)}deep${'</b>'.repeat(depth)}</div>`);
  assert.equal($('.card').text(), 'deep');
  assert.equal($('.card').find('b').length, depth);
});
