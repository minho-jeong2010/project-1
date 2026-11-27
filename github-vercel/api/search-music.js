const { setCors, sendJson, searchDeezerServer, searchItunesServer } = require('./_shared');

module.exports = async function handler(req, res) {
  if (setCors(req, res)) return;
  const q = String(req.query?.q || '').trim();
  if (!q) return sendJson(res, 400, { error: '검색어를 입력해 주세요.', results: [] });

  try {
    const [dz, it] = await Promise.all([
      searchDeezerServer(q, 12),
      searchItunesServer(q, 10),
    ]);
    const seen = new Set();
    const results = [];
    for (const item of [...dz, ...it]) {
      const k = `${item.title} ${item.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      results.push(item);
    }
    return sendJson(res, 200, { results: results.slice(0, 18) });
  } catch {
    return sendJson(res, 500, { error: '음악 검색 중 오류가 발생했습니다.', results: [] });
  }
};
