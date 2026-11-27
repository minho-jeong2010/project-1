const {
  setCors,
  sendJson,
  formatAgeDaysKo,
  searchYouTubeResults,
  searchDeezerServer,
  searchItunesServer,
} = require('./_shared');

const QUERIES = {
  all: ['kpop top hits', 'pop hits', 'yoasobi jpop'],
  podcast: ['10cm acoustic', 'jazz cafe live', 'acoustic ballad'],
  happy: ['seventeen fighting', 'pharrell happy', 'mrs green apple'],
  workout: ['aespa supernova', 'imagine dragons believer', 'le sserafim antifragile'],
  energy: ['bts dynamite', 'coldplay viva la vida', 'day6 welcome to the show'],
  chill: ['yerin baek', 'keshi limbo', 'lauv steal the show'],
  commute: ['day6 time of our life', 'newjeans attention', 'younha event horizon'],
  focus: ['yiruma river flows in you', 'joe hisaishi', 'lofi chill beats'],
  romance: ['melomance love maybe', 'iu through the night', 'ed sheeran perfect'],
  sleep: ['iu lullaby', 'debussy clair de lune', 'lee hi breathe'],
  sad: ['park hyo shin wild flower', 'adele someone like you', 'kenshi yonezu lemon'],
  party: ['bruno mars uptown funk', 'dua lipa levitating', 'psy gangnam style'],
  genre_pop: ['the weeknd', 'taylor swift', 'dua lipa'],
  genre_jpop: ['yoasobi', 'kenshi yonezu', 'fujii kaze'],
  genre_vocaloid: ['deco 27 hatsune miku', 'kanaria vocaloid', 'pinocchiop miku'],
  genre_punk: ['green day', 'blink 182', 'paramore'],
  genre_funk: ['earth wind fire', 'jamiroquai', 'bruno mars treasure'],
  genre_kpop: ['newjeans', 'aespa', 'ive'],
  genre_hiphop: ['kendrick lamar', 'zico', 'dpr live'],
  genre_rnb: ['frank ocean', 'sza', 'crush'],
  genre_citypop: ['mariya takeuchi', 'miki matsubara', 'yukika neon'],
  genre_edm: ['avicii', 'zedd', 'peggy gou'],
  genre_jazz: ['chet baker', 'laufey', 'norah jones'],
};

const GENRE_LATEST_QUERY = {
  all: 'kpop pop jpop new song official audio',
  genre_pop: 'pop new song official audio',
  genre_jpop: 'jpop new song official audio',
  genre_vocaloid: 'vocaloid hatsune miku original MV',
  genre_punk: 'pop punk rock new song',
  genre_funk: 'funk disco groove new song',
  genre_kpop: 'kpop new song MV official',
  genre_hiphop: 'hip hop rap new track',
  genre_rnb: 'rnb soul new song',
  genre_citypop: 'city pop retro synth new song',
  genre_edm: 'edm electronic house new track',
  genre_jazz: 'jazz acoustic new track',
};

function dedupTracks(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || !item.title || !item.previewUrl) continue;
    const k = `${item.title} ${item.artist}`.toLowerCase().replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '');
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

module.exports = async function handler(req, res) {
  if (setCors(req, res)) return;
  try {
    const mood = String(req.query?.mood || 'all').trim() || 'all';
    const genre = String(req.query?.genre || 'all').trim() || 'all';
    const refresh = req.query?.refresh === '1';

    if (mood === 'latest') {
      const ytQuery = GENRE_LATEST_QUERY[genre] || GENRE_LATEST_QUERY.all;
      const plPromise = genre === 'all'
        ? fetch(`https://api.deezer.com/search/playlist?q=${encodeURIComponent('new kpop pop 2026')}&limit=3`, {
            signal: AbortSignal.timeout(5000),
          }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        : Promise.resolve(null);

      const [ytMonth, ytDate, dzPlResp] = await Promise.all([
        searchYouTubeResults(ytQuery, 'recent_month'),
        searchYouTubeResults(ytQuery, 'sort_date'),
        plPromise,
      ]);

      const cutoffMs = Date.now() - 60 * 24 * 60 * 60 * 1000;
      const ytCollected = [];
      const dzCollected = [];

      // 1) Enrich recent (< 60d) YouTube videos first so genre selection (e.g. Vocaloid, K-Pop, J-Pop) stays accurate
      const ytRecent = [...ytMonth, ...ytDate].filter(
        (v) => typeof v.publishedAgeDays === 'number' && v.publishedAgeDays < 60 && v.durationSec >= 75 && v.durationSec <= 600
      );
      const ytTop = ytRecent.slice(0, 10);
      const enriched = await Promise.allSettled(
        ytTop.map(async (v) => {
          const cleanTitle = v.title
            .replace(/【[^】]*】/g, ' ')
            .replace(/\((official|mv|m\/v|music video|lyric video|audio|live)[^)]*\)/gi, '')
            .replace(/\[(official|mv|m\/v|music video|lyric video|audio|live)[^\]]*\]/gi, '')
            .replace(/\s+/g, ' ')
            .trim();
          const dz = await searchDeezerServer(`${cleanTitle} ${v.artist}`, 3);
          const itCountry = (genre === 'genre_vocaloid' || genre === 'genre_jpop') ? 'JP' : 'KR';
          const hit = dz[0] || (await searchItunesServer(`${cleanTitle} ${v.artist}`, 2, itCountry))[0];
          if (!hit) return null;
          return {
            ...hit,
            videoId: v.videoId,
            artworkUrl: hit.artworkUrl || v.artworkUrl,
            externalUrl: v.externalUrl,
            publishedText: v.publishedText || formatAgeDaysKo(v.publishedAgeDays),
            publishedAgeDays: v.publishedAgeDays,
          };
        })
      );
      for (const e of enriched) {
        if (e.status === 'fulfilled' && e.value) ytCollected.push(e.value);
      }

      // 2) Deezer verified < 60d tracks scoped to playlist (for all) or genre artist/keyword search
      const dzCandIds = [];
      if (genre === 'all') {
        const pls = dzPlResp?.data || [];
        const plTracksBatches = await Promise.allSettled(
          pls.slice(0, 2).map((p) =>
            fetch(`https://api.deezer.com/playlist/${p.id}/tracks?limit=20`, { signal: AbortSignal.timeout(5000) })
              .then((r) => (r.ok ? r.json() : null))
          )
        );
        for (const b of plTracksBatches) {
          if (b.status === 'fulfilled' && Array.isArray(b.value?.data)) {
            for (const t of b.value.data) {
              if (t?.id && t?.preview) dzCandIds.push(t.id);
            }
          }
        }
      } else {
        const gQueries = QUERIES[genre] || [genre.replace('genre_', '')];
        const gSearch = await Promise.allSettled(
          gQueries.slice(0, 3).map((gq) =>
            fetch(`https://api.deezer.com/search?q=${encodeURIComponent(gq)}&limit=10`, { signal: AbortSignal.timeout(5000) })
              .then((r) => (r.ok ? r.json() : null))
          )
        );
        for (const b of gSearch) {
          if (b.status === 'fulfilled' && Array.isArray(b.value?.data)) {
            for (const t of b.value.data) {
              if (t?.id && t?.preview) dzCandIds.push(t.id);
            }
          }
        }
      }
      const dzDetails = await Promise.allSettled(
        dzCandIds.slice(0, 18).map((id) =>
          fetch(`https://api.deezer.com/track/${id}`, { signal: AbortSignal.timeout(4500) })
            .then((r) => (r.ok ? r.json() : null))
        )
      );
      for (const d of dzDetails) {
        if (d.status !== 'fulfilled' || !d.value?.release_date || !d.value?.preview) continue;
        const relMs = Date.parse(d.value.release_date);
        if (!Number.isFinite(relMs) || relMs < cutoffMs) continue;
        const ageDays = Math.max(0, Math.floor((Date.now() - relMs) / 86400000));
        if (ageDays >= 60) continue;
        dzCollected.push({
          id: `dz-${d.value.id}`,
          title: d.value.title_short || d.value.title,
          artist: d.value.artist?.name || 'Unknown Artist',
          album: d.value.album?.title || 'Music',
          artworkUrl: d.value.album?.cover_big || d.value.album?.cover_medium || '',
          durationSec: Number(d.value.duration) || 180,
          previewUrl: d.value.preview,
          externalUrl: d.value.link || '',
          publishedText: formatAgeDaysKo(ageDays),
          publishedAgeDays: ageDays,
        });
      }

      let finalTracks = dedupTracks(genre === 'all' ? [...dzCollected, ...ytCollected] : [...ytCollected, ...dzCollected]);
      if (finalTracks.length < 8) {
        const itCountry = (genre === 'genre_vocaloid' || genre === 'genre_jpop') ? 'JP' : (genre === 'genre_kpop' || genre === 'all' ? 'KR' : 'US');
        const itQueries = genre === 'all'
          ? ['new pop kpop']
          : genre === 'genre_vocaloid'
            ? ['初音ミク', 'vocaloid', '重音テト']
            : genre === 'genre_jpop'
              ? ['YOASOBI', '米津玄師', 'jpop']
              : (QUERIES[genre] || [genre.replace('genre_', '')]);
        const itBatches = await Promise.allSettled(
          itQueries.slice(0, 3).map((q) => searchItunesServer(q, 35, itCountry))
        );
        const itRecent = [];
        for (const b of itBatches) {
          if (b.status === 'fulfilled') {
            itRecent.push(...b.value.filter((t) => typeof t.publishedAgeDays === 'number' && t.publishedAgeDays < 60));
          }
        }
        finalTracks = dedupTracks([...finalTracks, ...itRecent]);
      }
      if (refresh) finalTracks.sort(() => Math.random() - 0.5);
      return sendJson(res, 200, { tracks: finalTracks.slice(0, 10), source: 'vercel-api' });
    }

    const queries = [];
    if (mood !== 'all' && genre !== 'all') {
      const mQ = QUERIES[mood]?.[0] || mood;
      const gQ = QUERIES[genre]?.[0] || genre.replace('genre_', '');
      queries.push(`${gQ} ${mood}`, `${mQ} ${genre.replace('genre_', '')}`, gQ);
    } else {
      const target = genre !== 'all' ? genre : mood;
      queries.push(...(QUERIES[target] || ['kpop hits', 'pop hits']));
    }

    const batches = await Promise.allSettled(
      queries.slice(0, 3).map((q) => searchDeezerServer(q, 8))
    );
    const pool = [];
    for (const b of batches) {
      if (b.status === 'fulfilled') pool.push(...b.value);
    }
    if (pool.length < 6) {
      const itExtra = await searchItunesServer(queries[0], 10);
      pool.push(...itExtra);
    }
    const tracks = dedupTracks(pool);
    if (refresh) tracks.sort(() => Math.random() - 0.5);
    return sendJson(res, 200, { tracks: tracks.slice(0, 10), source: 'vercel-api' });
  } catch (err) {
    return sendJson(res, 500, { error: err instanceof Error ? err.message : '추천 트랙 로드 오류', tracks: [] });
  }
};
