// cheerio for the scrapers. Load it from here, never with require('cheerio').
//
// cheerio 1.2.0 (the newest) asks for domutils 3, which has open security alerts; package.json overrides it
// with domutils 4.1 (fixed). The only thing cheerio's packages miss in domutils 4 is isTag, which moved to
// domhandler. This adds it back before cheerio loads. Remove this file and the override when cheerio itself
// uses domutils 4.
const { createRequire } = require('module');

const fromCheerio = createRequire(require.resolve('cheerio'));
const domutils = fromCheerio('domutils');
if (!domutils.isTag) {
  const { isTag } = fromCheerio('domhandler');
  require.cache[fromCheerio.resolve('domutils')].exports = { ...domutils, isTag };
}

module.exports = require('cheerio');
