const { setCors, sendJson, searchDeezerServer, searchItunesServer, searchYouTubeResults } = require('./_shared');

module.exports = async function handler(req, res) {
  if (setCors(req, res)) return;
  const q = String(req.query?.q || '').trim();
  if (!q) return sendJson(res, 400, { error: '검색어를 입력해 주세요.', results: [] });

  try {
    const [dz, it, yt] = await Promise.all([
      searchDeezerServer(q, 10),
      searchItunesServer(q, 8),
      searchYouTubeResults(q, 'default'),
    ]);

    const ytFiltered = yt.filter((v) => v.videoId && v.durationSec >= 45 && v.durationSec <= 900);
    const seen = new Set();
    const results = [];

    // Pair top Deezer/iTunes results with a matching YouTube videoId when possible
    for (const item of [...dz, ...it]) {
      const k = `${item.title} ${item.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const tLow = item.title.toLowerCase();
      const matchedYt = ytFiltered.find((v) => v.title.toLowerCase().includes(tLow)) || null;
      results.push({
        ...item,
        videoId: matchedYt ? matchedYt.videoId : undefined,
        externalUrl: matchedYt ? matchedYt.externalUrl : item.externalUrl,
      });
    }

    // Also include top direct YouTube tracks (with fallback previewUrl from top audio match if available)
    const fallbackPreview = dz[0]?.previewUrl || it[0]?.previewUrl || '';
    for (const v of ytFiltered.slice(0, 6)) {
      const k = `${v.title} ${v.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      results.push({
        id: `yt-${v.videoId}`,
        videoId: v.videoId,
        title: v.title,
        artist: v.artist,
        album: 'YouTube',
        artworkUrl: v.artworkUrl,
        durationSec: v.durationSec || 180,
        previewUrl: fallbackPreview,
        externalUrl: v.externalUrl,
        publishedText: v.publishedText || '',
      });
    }

    return sendJson(res, 200, { results: results.slice(0, 18) });
  } catch {
    return sendJson(res, 500, { error: '음악 검색 중 오류가 발생했습니다.', results: [] });
  }
};
