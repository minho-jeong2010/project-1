const { setCors, sendJson } = require('./_shared');

module.exports = async function handler(req, res) {
  if (setCors(req, res)) return;
  const title = String(req.query?.title || '').trim();
  const artist = String(req.query?.artist || '').trim();
  if (!title) return sendJson(res, 400, { error: '곡 제목이 필요합니다.' });

  try {
    const resp = await fetch(
      `https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`,
      { signal: AbortSignal.timeout(6000) }
    );
    const list = resp.ok ? await resp.json() : [];
    const hit = Array.isArray(list) ? (list.find((x) => x.syncedLyrics) || list[0]) : null;
    return sendJson(res, 200, {
      syncedLyrics: hit?.syncedLyrics || '',
      plainLyrics: hit?.plainLyrics || '',
    });
  } catch {
    return sendJson(res, 200, { syncedLyrics: '', plainLyrics: '' });
  }
};
