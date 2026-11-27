const { setCors, sendJson, readJsonBody, searchDeezerServer, searchItunesServer } = require('./_shared');

function extractYouTubeId(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.hostname.includes('youtu.be')) {
      return u.pathname.replace(/^\//, '').split('/')[0] || '';
    }
    if (u.hostname.includes('youtube.com') || u.hostname.includes('youtube-nocookie.com')) {
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      const m = u.pathname.match(/\/(?:shorts|embed|live)\/([^/?#]+)/);
      if (m) return m[1];
    }
  } catch {}
  return '';
}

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

    const ytId = extractYouTubeId(url);
    let meta = null;
    if (ytId) {
      try {
        const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}&format=json`, {
          signal: AbortSignal.timeout(4500),
        });
        if (r.ok) meta = await r.json();
      } catch {}
    }
    if (!meta || !meta.title) {
      try {
        const r = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(url)}`, {
          signal: AbortSignal.timeout(5000),
        });
        if (r.ok) meta = await r.json();
      } catch {}
    }

    if (!meta || !meta.title) {
      if (ytId) {
        return sendJson(res, 200, {
          query: ytId,
          candidates: [{
            id: `yt-${ytId}`,
            videoId: ytId,
            title: `YouTube 트랙 (${ytId})`,
            artist: 'YouTube',
            album: 'YouTube',
            artworkUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
            durationSec: 180,
            previewUrl: '',
            externalUrl: `https://www.youtube.com/watch?v=${ytId}`,
          }],
        });
      }
      return sendJson(res, 404, { error: '링크에서 곡 제목을 추출하지 못했습니다. 곡명으로 검색해 주세요.', candidates: [] });
    }

    const cleanedTitle = String(meta.title)
      .replace(/【[^】]*】/g, ' ')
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
      searchDeezerServer(query, 8),
      searchItunesServer(query, 6),
    ]);

    const candidates = [];
    if (ytId) {
      candidates.push({
        id: `yt-${ytId}`,
        videoId: ytId,
        title: cleanedTitle || meta.title,
        artist: cleanedAuthor || 'YouTube',
        album: 'YouTube',
        artworkUrl: meta.thumbnail_url || `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
        durationSec: dz[0]?.durationSec || it[0]?.durationSec || 180,
        previewUrl: dz[0]?.previewUrl || it[0]?.previewUrl || '',
        externalUrl: `https://www.youtube.com/watch?v=${ytId}`,
      });
    }

    const seen = new Set();
    for (const c of [...dz, ...it]) {
      const k = `${c.title} ${c.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      candidates.push({
        ...c,
        videoId: ytId || undefined,
      });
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
