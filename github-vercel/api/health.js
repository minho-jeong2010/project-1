const { setCors, sendJson } = require('./_shared');

module.exports = async function handler(req, res) {
  if (setCors(req, res)) return;
  sendJson(res, 200, {
    ok: true,
    mode: 'vercel-zero-build-api',
    timestamp: new Date().toISOString(),
  });
};
