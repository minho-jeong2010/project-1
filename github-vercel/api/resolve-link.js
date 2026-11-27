const { setCors, sendJson, readJsonBody, searchDeezerServer, searchItunesServer } = require('./_shared');

module.exports = async function handler(req, res) {
  if (setCors(req, res)) return;
  try {
    const body = req.method === 'POST' ? await readJsonBody(req) : {};
    const url = String(body.url || req.query?.url || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return sendJson(res, 400, { error: '올바른 http(s):// 링크를 입력해 주세요.' });
    }

    if (/\.(mp3|m4a|ogg|wav|aac)(\?.*)?$/i.test(url)) {
      const title = decodeURIComponent(url.split('/').pop().split('?')[0] || 'Audio Track').replace(/\.[^.]+$/, '');
      return sendJson(res, 200, {
        query: title,
        candidates: [{
          id: `url-${Date.now()}`,
          title,
          artist: '직접 링크 오디오',
          album: 'URL 스트림',
          artworkUrl: '',
          durationSec: 180,
          previewUrl: url,
          externalUrl: url,
        }],
      });
    }

    let meta = null;
    try {
      const r = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(url)}`, {
        signal: AbortSignal.timeout(6000),
      });
      if (r.ok) meta = await r.json();
    } catch {}

    if (!meta || !meta.title) {
      return sendJson(res, 404, { error: '링크에서 곡 제목을 추출하지 못했습니다. 곡명으로 검색해 주세요.', candidates: [] });
    }

    const cleanedTitle = String(meta.title)
      .replace(/\((official|mv|m\/v|music video|lyric video|audio|live|full ver\.?)[^)]*\)/gi, '')
      .replace(/\[(official|mv|m\/v|music video|lyric video|audio|live)[^\]]*\]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const cleanedAuthor = String(meta.author_name || '')
      .replace(/\s*-\s*topic$/i, '')
      .replace(/official$/i, '')
      .trim();
    const query = cleanedAuthor && !cleanedTitle.toLowerCase().includes(cleanedAuthor.toLowerCase())
      ? `${cleanedTitle} ${cleanedAuthor}`.trim()
      : cleanedTitle;

    const [dz, it] = await Promise.all([
      searchDeezerServer(query, 10),
      searchItunesServer(query, 8),
    ]);
    const seen = new Set();
    const candidates = [];
    for (const c of [...dz, ...it]) {
      const k = `${c.title} ${c.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      candidates.push(c);
    }
    return sendJson(res, 200, {
      query,
      thumbnailUrl: meta.thumbnail_url || '',
      candidates: candidates.slice(0, 12),
    });
  } catch {
    return sendJson(res, 500, { error: '링크 분석 중 오류가 발생했습니다.', candidates: [] });
  }
};
