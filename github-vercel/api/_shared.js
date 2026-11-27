function setCors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) raw = raw.slice(0, 1024 * 1024);
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function parsePublishedAgeDays(text) {
  if (!text) return undefined;
  const raw = String(text).toLowerCase().trim();
  if (/방금|초 전|분 전|시간 전|오늘|just now|second|minute|hour|today/i.test(raw)) return 0;
  if (/어제|yesterday/i.test(raw)) return 1;
  const mKo = raw.match(/(\d+)\s*(일|주|개월|달|년)\s*전/);
  if (mKo) {
    const n = Number(mKo[1]) || 0;
    if (mKo[2] === '일') return n;
    if (mKo[2] === '주') return n * 7;
    if (mKo[2] === '개월' || mKo[2] === '달') return n * 30;
    if (mKo[2] === '년') return n * 365;
  }
  const mEn = raw.match(/(\d+)\s*(day|week|month|year)s?\s*ago/);
  if (mEn) {
    const n = Number(mEn[1]) || 0;
    if (mEn[2] === 'day') return n;
    if (mEn[2] === 'week') return n * 7;
    if (mEn[2] === 'month') return n * 30;
    if (mEn[2] === 'year') return n * 365;
  }
  return undefined;
}

function formatAgeDaysKo(days) {
  if (days <= 0) return '오늘';
  if (days < 7) return `${days}일 전`;
  if (days < 30) return `${Math.floor(days / 7)}주 전`;
  return '1개월 전';
}

function parseDurationText(txt) {
  const parts = String(txt || '').split(':').map(Number);
  if (parts.some(Number.isNaN)) return 180;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 180;
}

function extractVideosFromYtData(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) extractVideosFromYtData(item, out);
    return out;
  }
  if (node.videoRenderer && node.videoRenderer.videoId) {
    const vr = node.videoRenderer;
    const title = vr.title?.runs?.map((r) => r.text).join('') || vr.title?.simpleText || '';
    const artist = vr.ownerText?.runs?.[0]?.text || vr.longBylineText?.runs?.[0]?.text || 'YouTube';
    const durText = vr.lengthText?.simpleText || '';
    const pubText = vr.publishedTimeText?.simpleText || '';
    const thumb = vr.thumbnail?.thumbnails?.slice(-1)[0]?.url || `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`;
    out.push({
      videoId: vr.videoId,
      title: title.trim(),
      artist: artist.replace(/\s*-\s*Topic$/i, '').trim(),
      durationSec: parseDurationText(durText),
      artworkUrl: thumb,
      publishedText: pubText,
      publishedAgeDays: parsePublishedAgeDays(pubText),
      externalUrl: `https://www.youtube.com/watch?v=${vr.videoId}`,
    });
    return out;
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') extractVideosFromYtData(val, out);
  }
  return out;
}

async function searchYouTubeResults(query, mode = 'default') {
  const sp = mode === 'recent_month' ? '&sp=EgQIBBAB' : mode === 'sort_date' ? '&sp=CAISAhAB' : '';
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${sp}`;
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8',
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!resp.ok) return [];
    const html = await resp.text();
    const m = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
    if (!m) return [];
    const data = JSON.parse(m[1]);
    return extractVideosFromYtData(data, []).slice(0, 18);
  } catch {
    return [];
  }
}

async function searchDeezerServer(query, limit = 10) {
  try {
    const resp = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${limit}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return [];
    const json = await resp.json();
    return (json.data || [])
      .filter((r) => r && r.title && r.preview)
      .map((r) => ({
        id: `dz-${r.id}`,
        title: r.title_short || r.title,
        artist: r.artist?.name || 'Unknown Artist',
        album: r.album?.title || 'Music',
        artworkUrl: r.album?.cover_big || r.album?.cover_medium || '',
        durationSec: Number(r.duration) || 180,
        previewUrl: r.preview,
        externalUrl: r.link || '',
      }));
  } catch {
    return [];
  }
}

async function searchItunesServer(query, limit = 10, country = 'KR') {
  try {
    const resp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&country=${encodeURIComponent(country)}&limit=${limit}`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (!resp.ok) return [];
    const json = await resp.json();
    return (json.results || [])
      .filter((r) => r && r.trackName && r.previewUrl)
      .map((r) => {
        const relMs = r.releaseDate ? Date.parse(r.releaseDate) : NaN;
        const ageDays = Number.isFinite(relMs) ? Math.max(0, Math.floor((Date.now() - relMs) / 86400000)) : undefined;
        return {
          id: `it-${r.trackId}`,
          title: r.trackName,
          artist: r.artistName || 'Unknown Artist',
          album: r.collectionName || 'Music',
          artworkUrl: String(r.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
          durationSec: Math.max(30, Math.round((Number(r.trackTimeMillis) || 180000) / 1000)),
          previewUrl: r.previewUrl,
          externalUrl: r.trackViewUrl || '',
          publishedAgeDays: ageDays,
          publishedText: ageDays !== undefined && ageDays < 60 ? formatAgeDaysKo(ageDays) : undefined,
        };
      });
  } catch {
    return [];
  }
}

module.exports = {
  setCors,
  sendJson,
  readJsonBody,
  parsePublishedAgeDays,
  formatAgeDaysKo,
  searchYouTubeResults,
  searchDeezerServer,
  searchItunesServer,
};
