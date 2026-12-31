// Express 4 does not catch a rejected promise from an async route, and an unhandled rejection stops the
// whole server. wrap() passes the error to the error handler in index.js instead.
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// A query parameter as trimmed text. Express gives an array for ?q=a&q=b (the first one counts) and an
// object for ?q[x]=a (ignored).
function queryText(value) {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' ? v.trim() : '';
}

module.exports = { wrap, queryText };
