const { setCors, sendJson, readJsonBody, searchDeezerServer, searchItunesServer, searchYouTubeResults } = require('./_shared');

module.exports = async function handler(req, res) {
  if (setCors(req, res)) return;
  try {
    const body = req.method === 'POST' ? await readJsonBody(req) : {};
    const title = String(body.title || req.query?.title || '').trim();
    const artist = String(body.artist || req.query?.artist || '').trim();
    const count = Math.min(20, Math.max(1, Number(body.count || req.query?.count) || 10));
    const seedQuery = `${artist} ${title}`.trim() || String(body.query || 'kpop pop hits');

    const [dzArtist, dzMix, itArtist, ytMix] = await Promise.all([
      artist ? searchDeezerServer(artist, 8) : Promise.resolve([]),
      searchDeezerServer(`${seedQuery} mix`, 10),
      searchItunesServer(artist || seedQuery, 10),
      searchYouTubeResults(`${seedQuery} similar songs playlist`, 'default'),
    ]);

    const ytByKey = new Map();
    for (const v of ytMix) {
      const k = `${v.title} ${v.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
      if (k && !ytByKey.has(k)) ytByKey.set(k, v);
    }

    const seen = new Set();
    const seedKey = `${title} ${artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
    if (seedKey) seen.add(seedKey);

    const tracks = [];
    for (const item of [...dzMix, ...dzArtist, ...itArtist]) {
      const k = `${item.title} ${item.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      tracks.push(item);
      if (tracks.length >= count) break;
    }

    // If still needing more, match top YouTube mix items with playable preview or include videoId for YT playback
    if (tracks.length < count) {
      for (const v of ytMix.slice(0, 8)) {
        const k = `${v.title} ${v.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
        if (!k || seen.has(k)) continue;
        seen.add(k);
        tracks.push({
          id: `yt-${v.videoId}`,
          videoId: v.videoId,
          title: v.title,
          artist: v.artist,
          album: 'YouTube',
          artworkUrl: v.artworkUrl,
          durationSec: v.durationSec || 180,
          previewUrl: '',
          externalUrl: v.externalUrl,
        });
        if (tracks.length >= count) break;
      }
    }

    return sendJson(res, 200, { tracks: tracks.slice(0, count) });
  } catch {
    return sendJson(res, 500, { error: '유사곡 추천 생성 중 오류가 발생했습니다.', tracks: [] });
  }
};
