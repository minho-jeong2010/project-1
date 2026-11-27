const { setCors, sendJson, readJsonBody, searchDeezerServer, searchItunesServer } = require('./_shared');

module.exports = async function handler(req, res) {
  if (setCors(req, res)) return;
  try {
    const body = req.method === 'POST' ? await readJsonBody(req) : {};
    const theme = String(body.theme || req.query?.theme || 'kpop pop hits').trim();
    const count = Math.min(20, Math.max(1, Number(body.count || req.query?.count) || 10));

    const [dz, it] = await Promise.all([
      searchDeezerServer(theme, count + 5),
      searchItunesServer(theme, count),
    ]);
    const seen = new Set();
    const tracks = [];
    for (const item of [...dz, ...it]) {
      const k = `${item.title} ${item.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      tracks.push(item);
      if (tracks.length >= count) break;
    }
    return sendJson(res, 200, { tracks });
  } catch {
    return sendJson(res, 500, { error: '플레이리스트 추천 생성 중 오류가 발생했습니다.', tracks: [] });
  }
};
