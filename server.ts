import {execFile} from 'child_process';
import crypto from 'crypto';
import dns from 'dns/promises';
import 'dotenv/config';
import express, {type NextFunction, type Request, type Response} from 'express';
import fs from 'fs/promises';
import http from 'http';
import multer from 'multer';
import net from 'net';
import os from 'os';
import path from 'path';
import {promisify} from 'util';
import {fileURLToPath} from 'url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const APP_URL = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const TMP_ROOT = path.resolve(os.tmpdir(), 'sona-vault-media');

interface OAuthSessionData {
  youtubeToken?: string;
  spotifyToken?: string;
  createdAt: number;
}

const oauthSessions = new Map<string, OAuthSessionData>();
const oauthStates = new Map<
  string,
  {provider: 'youtube' | 'spotify'; sid: string; codeVerifier?: string; expiresAt: number}
>();

function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('fc') || norm.startsWith('fd') || norm.startsWith('fe80')) return true;
    if (norm.startsWith('::ffff:')) {
      const v4 = norm.slice(7);
      return isPrivateOrReservedIp(v4);
    }
    return false;
  }
  return true;
}

async function validateExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('올바른 URL 형식이 아닙니다.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('http 또는 https 링크만 지원합니다.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('내부 네트워크 주소는 허용되지 않습니다.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('허용되지 않은 IP 대역입니다.');
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(host, {all: true});
    if (!records.length || records.some((rec) => isPrivateOrReservedIp(rec.address))) {
      throw new Error('보안 정책상 접근할 수 없는 호스트입니다.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('보안')) {
      throw err;
    }
    throw new Error('도메인 주소를 확인할 수 없습니다.');
  }

  return parsed;
}

function safeTempPath(ext: string): string {
  const safeExt = ext.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'bin';
  const name = `${crypto.randomUUID()}.${safeExt}`;
  const resolved = path.resolve(TMP_ROOT, name);
  if (!resolved.startsWith(TMP_ROOT + path.sep)) {
    throw new Error('Invalid temporary file path');
  }
  return resolved;
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        result[k] = decodeURIComponent(v);
      } catch {
        result[k] = v;
      }
    }
  }
  return result;
}

function pruneExpiredOAuthMemory(): void {
  const now = Date.now();
  for (const [k, st] of oauthStates.entries()) {
    if (st.expiresAt < now) {
      oauthStates.delete(k);
    }
  }
  const maxSessionAgeMs = 24 * 60 * 60 * 1000;
  for (const [sid, data] of oauthSessions.entries()) {
    if (now - data.createdAt > maxSessionAgeMs) {
      oauthSessions.delete(sid);
    }
  }
}

function getOrCreateSessionId(req: Request, res: Response): string {
  pruneExpiredOAuthMemory();
  const cookies = parseCookies(req);
  let sid = cookies['sona_sid'];
  if (!sid || !/^[a-f0-9-]{16,64}$/i.test(sid)) {
    sid = crypto.randomUUID();
    res.setHeader(
      'Set-Cookie',
      `sona_sid=${encodeURIComponent(sid)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=86400`,
    );
  }
  if (!oauthSessions.has(sid)) {
    oauthSessions.set(sid, {createdAt: Date.now()});
  }
  return sid;
}

function verifySameOriginMutation(req: Request, res: Response, next: NextFunction): void {
  const xRequested = req.headers['x-requested-with'];
  if (xRequested === 'SONA-Vault') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }
  res.status(403).json({error: '요청 출처를 확인할 수 없습니다.'});
}

function detectPlatform(urlObj: URL): {
  platform:
    | 'youtube'
    | 'youtube_music'
    | 'melon'
    | 'spotify'
    | 'soundcloud'
    | 'vimeo'
    | 'direct_media'
    | 'web_video';
  videoId?: string;
  spotifyTrackId?: string;
} {
  const host = urlObj.hostname.toLowerCase();
  const pathname = urlObj.pathname;

  if (host === 'music.youtube.com') {
    const v = urlObj.searchParams.get('v') || undefined;
    return {platform: 'youtube_music', videoId: v};
  }
  if (host.includes('youtube.com') || host === 'youtu.be') {
    let videoId = urlObj.searchParams.get('v') || undefined;
    if (!videoId && host === 'youtu.be') {
      videoId = pathname.replace(/^\/+/, '').split('/')[0] || undefined;
    }
    if (!videoId && pathname.startsWith('/shorts/')) {
      videoId = pathname.split('/')[2] || undefined;
    }
    return {platform: 'youtube', videoId};
  }
  if (host.includes('spotify.com')) {
    const match = pathname.match(/\/track\/([a-zA-Z0-9]+)/);
    return {platform: 'spotify', spotifyTrackId: match?.[1]};
  }
  if (host.includes('melon.com') || host === 'kko.to') {
    return {platform: 'melon'};
  }
  if (host.includes('soundcloud.com')) {
    return {platform: 'soundcloud'};
  }
  if (host.includes('vimeo.com')) {
    return {platform: 'vimeo'};
  }
  if (/\.(mp3|mp4|m4a|wav|webm|ogg|aac|flac)(\?.*)?$/i.test(pathname)) {
    return {platform: 'direct_media'};
  }
  return {platform: 'web_video'};
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .trim();
}

function extractMetaTag(html: string, propertyOrName: string): string {
  const escaped = propertyOrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
    'i',
  );
  const pattern2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
    'i',
  );
  const match = html.match(pattern1) || html.match(pattern2);
  return match?.[1] ? decodeHtmlEntities(match[1]) : '';
}

interface FederatedSearchItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  platform: 'youtube' | 'youtube_music' | 'melon' | 'catalog_search';
  artworkUrl: string;
  durationSec: number;
  previewUrl: string;
  externalUrl: string;
  sourceLabel: string;
  videoId?: string;
}

function parseClockDuration(text?: string): number {
  if (!text) return 180;
  const parts = text
    .trim()
    .split(':')
    .map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return 180;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 180;
}

function normalizeMatchTokens(str: string): string {
  return str
    .normalize('NFC')
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/official|mv|m\/v|lyrics|audio|topic|full|ver\.?|ost|가사|자막/gi, ' ')
    .replace(/[^\w가-힣]+/g, ' ')
    .trim();
}

async function searchYouTubeResults(
  query: string,
  mode: 'youtube' | 'youtube_music' | 'youtube_song',
): Promise<FederatedSearchItem[]> {
  const spParam =
    mode === 'youtube_music'
      ? '&sp=EgWKAQIQAWoKEAMQBBAJEAoQBQ%3D%3D'
      : mode === 'youtube_song'
        ? '&sp=EgIYAw%3D%3D'
        : '';
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${spParam}`;
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(7000),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
    },
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const match = html.match(/var ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/);
  if (!match?.[1]) return [];

  const data = JSON.parse(match[1]) as {
    contents?: {
      twoColumnSearchResultsRenderer?: {
        primaryContents?: {
          sectionListRenderer?: {
            contents?: Array<{
              itemSectionRenderer?: {
                contents?: Array<{
                  videoRenderer?: {
                    videoId?: string;
                    title?: {runs?: Array<{text?: string}>};
                    ownerText?: {runs?: Array<{text?: string}>};
                    lengthText?: {simpleText?: string};
                    thumbnail?: {thumbnails?: Array<{url?: string}>};
                  };
                }>;
              };
            }>;
          };
        };
      };
    };
  };

  const sections =
    data.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  const items: FederatedSearchItem[] = [];
  const outPlatform = mode === 'youtube' ? 'youtube' : 'youtube_music';
  const maxItems = mode === 'youtube_song' ? 15 : 8;

  for (const sec of sections) {
    const contents = sec.itemSectionRenderer?.contents || [];
    for (const c of contents) {
      const v = c.videoRenderer;
      if (!v?.videoId) continue;
      const rawTitle = v.title?.runs?.map((r) => r.text || '').join('') || '';
      if (!rawTitle) continue;
      const channel = (v.ownerText?.runs?.[0]?.text || 'YouTube').replace(/ - Topic$/i, '').trim();
      const thumb =
        v.thumbnail?.thumbnails?.[v.thumbnail.thumbnails.length - 1]?.url ||
        `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

      items.push({
        id: `${outPlatform}-${v.videoId}`,
        title: rawTitle,
        artist: channel,
        album: outPlatform === 'youtube_music' ? 'YouTube Music' : 'YouTube',
        platform: outPlatform,
        artworkUrl: thumb,
        durationSec: parseClockDuration(v.lengthText?.simpleText),
        previewUrl: '',
        externalUrl:
          outPlatform === 'youtube_music'
            ? `https://music.youtube.com/watch?v=${v.videoId}`
            : `https://www.youtube.com/watch?v=${v.videoId}`,
        sourceLabel: outPlatform === 'youtube_music' ? 'YouTube Music' : 'YouTube',
        videoId: v.videoId,
      });
      if (items.length >= maxItems) return items;
    }
  }
  return items;
}

async function searchDeezerThemeTracks(queries: string[]): Promise<FederatedSearchItem[]> {
  const items: FederatedSearchItem[] = [];
  const playlistIds: number[] = [];

  for (const q of queries.slice(0, 3)) {
    try {
      const pResp = await fetch(
        `https://api.deezer.com/search/playlist?q=${encodeURIComponent(q)}&limit=3`,
        {signal: AbortSignal.timeout(5000)},
      );
      if (!pResp.ok) continue;
      const pJson = (await pResp.json()) as {data?: Array<{id?: number; nb_tracks?: number}>};
      for (const pl of pJson.data || []) {
        if (pl.id && (pl.nb_tracks || 0) >= 5 && !playlistIds.includes(pl.id)) {
          playlistIds.push(pl.id);
        }
      }
      if (playlistIds.length >= 2) break;
    } catch {
      // try next query
    }
  }

  const trackBatches = await Promise.allSettled(
    playlistIds.slice(0, 2).map(async (pid) => {
      const resp = await fetch(`https://api.deezer.com/playlist/${pid}/tracks?limit=25`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) return [];
      const json = (await resp.json()) as {
        data?: Array<{
          id?: number;
          title?: string;
          duration?: number;
          preview?: string;
          link?: string;
          artist?: {name?: string};
          album?: {title?: string; cover_big?: string; cover_medium?: string};
        }>;
      };
      return json.data || [];
    }),
  );

  for (const batch of trackBatches) {
    if (batch.status !== 'fulfilled') continue;
    for (const t of batch.value) {
      if (!t.title || !t.artist?.name) continue;
      items.push({
        id: `deezer-theme-${t.id || crypto.randomUUID()}`,
        title: t.title,
        artist: t.artist.name,
        album: t.album?.title || '테마 추천',
        platform: 'catalog_search',
        artworkUrl: t.album?.cover_big || t.album?.cover_medium || '',
        durationSec: t.duration || 180,
        previewUrl: t.preview || '',
        externalUrl: t.link || '',
        sourceLabel: '테마 맞춤 추천',
      });
    }
  }
  return items;
}

async function searchMelonResults(query: string): Promise<FederatedSearchItem[]> {
  const url = `https://www.melon.com/search/song/index.htm?q=${encodeURIComponent(query)}`;
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(6000),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'ko-KR,ko;q=0.9',
    },
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const rows = html.split('<tr').slice(1, 14);
  const items: FederatedSearchItem[] = [];

  for (const tr of rows) {
    const idMatch = tr.match(/goSongDetail\('(\d+)'\)/);
    const titleMatch =
      tr.match(/class="fc_gray"[^>]*title="([^"]+)"/) ||
      tr.match(/class="fc_gray"[^>]*>([^<]+)<\/a>/);
    const artistMatch = tr.match(/goArtistDetail\('[^']+'\)[^>]*>([^<]+)<\/a>/);
    const albumMatch = tr.match(/goAlbumDetail\('(\d+)'\)[^>]*>([^<]+)<\/a>/);

    const songId = idMatch?.[1];
    const title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]) : '';
    const artist = artistMatch?.[1] ? decodeHtmlEntities(artistMatch[1]) : '';
    const album = albumMatch?.[2] ? decodeHtmlEntities(albumMatch[2]) : 'Melon';

    if (!songId || !title) continue;
    items.push({
      id: `melon-${songId}`,
      title,
      artist: artist || 'Melon Artist',
      album,
      platform: 'melon',
      artworkUrl: '',
      durationSec: 210,
      previewUrl: '',
      externalUrl: `https://www.melon.com/song/detail.htm?songId=${songId}`,
      sourceLabel: 'Melon',
    });
    if (items.length >= 6) break;
  }
  return items;
}

async function searchCatalogStreams(query: string): Promise<FederatedSearchItem[]> {
  const results: FederatedSearchItem[] = [];

  const [itunesRes, deezerRes] = await Promise.allSettled([
    fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&country=KR&limit=8`,
      {signal: AbortSignal.timeout(5500)},
    ).then((r) => (r.ok ? r.json() : null)),
    fetch(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=8`, {
      signal: AbortSignal.timeout(5500),
    }).then((r) => (r.ok ? r.json() : null)),
  ]);

  if (itunesRes.status === 'fulfilled' && itunesRes.value?.results) {
    for (const item of itunesRes.value.results as Array<{
      trackId?: number;
      trackName?: string;
      artistName?: string;
      collectionName?: string;
      artworkUrl100?: string;
      trackTimeMillis?: number;
      previewUrl?: string;
      trackViewUrl?: string;
    }>) {
      if (!item.trackName || !item.artistName) continue;
      results.push({
        id: `itunes-${item.trackId || crypto.randomUUID()}`,
        title: item.trackName,
        artist: item.artistName,
        album: item.collectionName || 'Single',
        platform: 'catalog_search',
        artworkUrl: (item.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
        durationSec: Math.max(30, Math.round((item.trackTimeMillis || 180000) / 1000)),
        previewUrl: item.previewUrl || '',
        externalUrl: item.trackViewUrl || '',
        sourceLabel: 'iTunes 음원',
      });
    }
  }

  if (deezerRes.status === 'fulfilled' && deezerRes.value?.data) {
    for (const item of deezerRes.value.data as Array<{
      id?: number;
      title?: string;
      duration?: number;
      preview?: string;
      link?: string;
      artist?: {name?: string};
      album?: {title?: string; cover_big?: string; cover_medium?: string};
    }>) {
      if (!item.title || !item.artist?.name) continue;
      results.push({
        id: `deezer-${item.id || crypto.randomUUID()}`,
        title: item.title,
        artist: item.artist.name,
        album: item.album?.title || 'Single',
        platform: 'catalog_search',
        artworkUrl: item.album?.cover_big || item.album?.cover_medium || '',
        durationSec: item.duration || 180,
        previewUrl: item.preview || '',
        externalUrl: item.link || '',
        sourceLabel: 'Deezer 음원',
      });
    }
  }

  return results;
}

async function searchMusicCatalog(query: string): Promise<FederatedSearchItem[]> {
  const q = query.trim();
  if (!q) return [];

  const [ytMusicRes, ytRes, melonRes, catalogRes] = await Promise.allSettled([
    searchYouTubeResults(q, 'youtube_music'),
    searchYouTubeResults(q, 'youtube'),
    searchMelonResults(q),
    searchCatalogStreams(q),
  ]);

  const ytMusicItems = ytMusicRes.status === 'fulfilled' ? ytMusicRes.value : [];
  const ytItemsRaw = ytRes.status === 'fulfilled' ? ytRes.value : [];
  const melonItems = melonRes.status === 'fulfilled' ? melonRes.value : [];
  const catalogItems = catalogRes.status === 'fulfilled' ? catalogRes.value : [];

  // Deduplicate videoId between YouTube Music and YouTube
  const seenVideoIds = new Set(ytMusicItems.map((i) => i.videoId).filter(Boolean));
  const ytItems = ytItemsRaw.filter((i) => !i.videoId || !seenVideoIds.has(i.videoId));

  // Cross-enrich YouTube & Melon items with matched preview streams & covers when available
  const enrichFromCatalog = (item: FederatedSearchItem): FederatedSearchItem => {
    const normTitle = normalizeMatchTokens(item.title);
    const normArtist = normalizeMatchTokens(item.artist);
    const match = catalogItems.find((cat) => {
      const cTitle = normalizeMatchTokens(cat.title);
      const cArtist = normalizeMatchTokens(cat.artist);
      const titleOverlap =
        (normTitle && cTitle && (normTitle.includes(cTitle) || cTitle.includes(normTitle))) ||
        false;
      const artistOverlap =
        (normArtist && cArtist && (normArtist.includes(cArtist) || cArtist.includes(normArtist))) ||
        false;
      return titleOverlap && (artistOverlap || normTitle.length >= 4);
    });
    if (!match) return item;
    return {
      ...item,
      previewUrl: item.previewUrl || match.previewUrl,
      artworkUrl: item.artworkUrl || match.artworkUrl,
    };
  };

  const enrichedYtMusic = ytMusicItems.map(enrichFromCatalog);
  const enrichedYt = ytItems.map(enrichFromCatalog);
  const enrichedMelon = melonItems.map(enrichFromCatalog);

  // Interleave federated results across platforms for balanced unified discovery
  const combined: FederatedSearchItem[] = [];
  const maxLen = Math.max(
    enrichedYtMusic.length,
    enrichedYt.length,
    enrichedMelon.length,
    catalogItems.length,
  );
  for (let i = 0; i < maxLen; i++) {
    if (enrichedYtMusic[i]) combined.push(enrichedYtMusic[i]);
    if (enrichedYt[i]) combined.push(enrichedYt[i]);
    if (enrichedMelon[i]) combined.push(enrichedMelon[i]);
    if (catalogItems[i]) combined.push(catalogItems[i]);
  }

  return combined.slice(0, 24);
}

async function fetchYouTubeRadioMix(videoId: string): Promise<FederatedSearchItem[]> {
  const url = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&list=RD${encodeURIComponent(videoId)}`;
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(7000),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
    },
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const match = html.match(/var ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/);
  if (!match?.[1]) return [];

  const data = JSON.parse(match[1]) as {
    contents?: {
      twoColumnWatchNextResults?: {
        playlist?: {
          playlist?: {
            contents?: Array<{
              playlistPanelVideoRenderer?: {
                videoId?: string;
                title?: {simpleText?: string; runs?: Array<{text?: string}>};
                shortBylineText?: {runs?: Array<{text?: string}>};
                lengthText?: {simpleText?: string};
                thumbnail?: {thumbnails?: Array<{url?: string}>};
              };
            }>;
          };
        };
      };
    };
  };

  const plContents =
    data.contents?.twoColumnWatchNextResults?.playlist?.playlist?.contents || [];
  const items: FederatedSearchItem[] = [];

  for (const entry of plContents) {
    const v = entry.playlistPanelVideoRenderer;
    if (!v?.videoId || v.videoId === videoId) continue;
    const rawTitle =
      v.title?.simpleText || v.title?.runs?.map((r) => r.text || '').join('') || '';
    if (!rawTitle) continue;

    const artist = (v.shortBylineText?.runs?.[0]?.text || 'YouTube Music')
      .replace(/ - Topic$/i, '')
      .trim();
    const thumb =
      v.thumbnail?.thumbnails?.[v.thumbnail.thumbnails.length - 1]?.url ||
      `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

    items.push({
      id: `ytmix-${v.videoId}`,
      title: rawTitle,
      artist,
      album: 'YouTube Music Mix',
      platform: 'youtube_music',
      artworkUrl: thumb,
      durationSec: parseClockDuration(v.lengthText?.simpleText),
      previewUrl: '',
      externalUrl: `https://music.youtube.com/watch?v=${v.videoId}`,
      sourceLabel: 'YouTube 유사 추천',
      videoId: v.videoId,
    });
  }

  return items;
}

interface CleanSongMeta {
  title: string;
  artist: string;
  queries: string[];
}

const KNOWN_LABEL_CHANNEL_RE =
  /1theK\s*\([^)]*\)|Stone Music Entertainment|SMTOWN|HYBE LABELS|JYP Entertainment|YG Entertainment|GENIE MUSIC|Warner Music Korea|Bugs!|Kakao Entertainment|STARSHIP|STUDIO CHOOM|MBCkpop|KBS Kpop|SBSKPOP|M2|dingo music|COLORS|VEVO/gi;

const NON_SONG_TITLE_RE =
  /1\s*hour|한시간|모음|플레이리스트|playlist|메들리|medley|reaction|리액션|노래방|karaoke|mr\s*제거|teaser|티저|highlight\s*medley|하이라이트\s*메들리|하이라이트|behind|비하인드|making|메이킹|full\s*cam|fancam|직캠|1분\s*듣기/i;

const VARIANT_MISMATCH_RE =
  /ai\s*assisted|ai\s*cover|ai\s*ver|prediction\s*ver|cover|커버|mr|반주|inst\.?|instrumental|acoustic\s*ver|piano\s*ver|피아노|lofi|lo-fi|remix|리믹스|mashup|sped\s*up|slowed|reverb|nightcore|8d\s*audio|pitched|1\s*hour|loop|반복|노래방|karaoke|teaser|티저|preview|highlight|하이라이트/i;

function cleanSongMeta(rawTitle: string, rawArtist: string): CleanSongMeta {
  const uploaderArtist = (rawArtist || '')
    .normalize('NFC')
    .replace(/ - Topic$/i, '')
    .replace(KNOWN_LABEL_CHANNEL_RE, '')
    .replace(/^\[[^\]]*\]\s*/g, '')
    .replace(/^[및&\s,]+|[및&\s,]+$/g, '')
    .trim();

  let title = (rawTitle || '')
    .normalize('NFC')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*(official|mv|m\/v|video|lyrics|가사|자막|ost|part|audio|live|performance|ver\.?|color\s*coded|han|rom|eng)[^)]*\)/gi, ' ')
    .replace(/\b(Official\s*(Music\s*)?Video|Official\s*M\/V|Official\s*Audio|Music\s*Video|M\/V|MV)\b/gi, ' ')
    .replace(/["'“”‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Fallback if stripping brackets emptied the title
  if (!title) {
    title = (rawTitle || '').normalize('NFC').replace(/[\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  let artist = uploaderArtist;
  const splitPair = (sep: string): [string, string] | null => {
    if (!title.includes(sep)) return null;
    const idx = title.indexOf(sep);
    const left = title.slice(0, idx).trim();
    const right = title.slice(idx + sep.length).trim();
    if (!left || !right) return null;
    return [left, right];
  };

  const underscorePair = splitPair(' _ ');
  const dashPair = underscorePair ? null : splitPair(' - ');
  const pair = underscorePair || dashPair;

  if (pair) {
    const [left, right] = pair;
    if (underscorePair) {
      artist = left;
      title = right;
    } else if (right.length >= left.length || left.length <= 18) {
      // Standard "Artist - Song Title" format (overrides YouTube channel uploader like "웅키")
      artist = left;
      title = right;
    } else {
      // "Song Title - Artist" format
      title = left;
      artist = right;
    }
  }

  // Strip remaining parenthetical tags like (Lee Boram) for clean search queries
  const bareTitle = title.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || title;
  const bareArtist = artist.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || artist;

  const queries: string[] = [];
  if (bareArtist && bareTitle) {
    queries.push(`${bareArtist} ${bareTitle}`);
  }
  if (bareTitle) {
    queries.push(bareTitle);
  }
  if (uploaderArtist && uploaderArtist !== bareArtist && bareTitle) {
    queries.push(`${uploaderArtist} ${bareTitle}`);
  }
  if (bareTitle.includes('/')) {
    const firstPart = bareTitle.split('/')[0]?.trim();
    if (firstPart && firstPart.length >= 2) queries.push(firstPart);
  }

  return {
    title: bareTitle || rawTitle.trim(),
    artist: bareArtist || rawArtist.trim(),
    queries: Array.from(new Set(queries.map((q) => q.replace(/\s+/g, ' ').trim()).filter(Boolean))),
  };
}

let cachedScClientId: {id: string; fetchedAt: number} | null = null;

async function getSoundCloudClientId(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedScClientId && Date.now() - cachedScClientId.fetchedAt < 50 * 60 * 1000) {
    return cachedScClientId.id;
  }

  const scPage = await fetch('https://soundcloud.com', {
    signal: AbortSignal.timeout(7000),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    },
  });
  if (!scPage.ok) {
    throw new Error('음원 스트림 초기화에 실패했습니다.');
  }
  const html = await scPage.text();
  const jsUrls = Array.from(html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js/g)).map(
    (m) => m[0],
  );

  for (const jsUrl of jsUrls.slice(-5).reverse()) {
    try {
      const jsText = await fetch(jsUrl, {signal: AbortSignal.timeout(6000)}).then((r) =>
        r.ok ? r.text() : '',
      );
      const match = jsText.match(/client_id:"([a-zA-Z0-9]+)"/);
      if (match?.[1]) {
        cachedScClientId = {id: match[1], fetchedAt: Date.now()};
        return match[1];
      }
    } catch {
      // try next asset chunk
    }
  }
  throw new Error('SoundCloud 클라이언트 식별자를 가져오지 못했습니다.');
}

interface SoundCloudTranscoding {
  url?: string;
  preset?: string;
  format?: {protocol?: string; mime_type?: string};
}

interface SoundCloudTrackObject {
  id?: number;
  title?: string;
  duration?: number;
  full_duration?: number;
  policy?: string;
  streamable?: boolean;
  playback_count?: number;
  permalink_url?: string;
  artwork_url?: string;
  user?: {username?: string};
  media?: {transcodings?: SoundCloudTranscoding[]};
}

async function resolveSoundCloudTranscodingUrl(
  track: SoundCloudTrackObject,
  clientId: string,
): Promise<string | null> {
  const transcodings = track.media?.transcodings || [];
  if (transcodings.length === 0) return null;

  const sorted = [...transcodings].sort((a, b) => {
    const score = (tr: SoundCloudTranscoding) => {
      const preset = (tr.preset || '').toLowerCase();
      const mime = (tr.format?.mime_type || '').toLowerCase();
      let s = 0;
      if (preset.includes('flac') || preset.includes('wav') || preset.includes('lossless')) s += 160;
      else if (preset.includes('aac_256') || preset.includes('hq')) s += 120;
      else if (preset.includes('aac_160')) s += 85;
      else if (preset.includes('opus')) s += 70;
      else if (preset.includes('mp3')) s += 35;
      else if (preset.includes('abr_sq')) s += 20;
      else if (preset.includes('aac_96')) s += 10;
      if (mime.includes('mp4a') || mime.includes('opus')) s += 10;
      else if (mime.includes('mpeg')) s += 5;
      if (tr.format?.protocol === 'progressive') s += 5;
      return s;
    };
    return score(b) - score(a);
  });

  for (const tr of sorted) {
    if (!tr.url) continue;
    try {
      const metaResp = await fetch(`${tr.url}?client_id=${encodeURIComponent(clientId)}`, {
        signal: AbortSignal.timeout(5500),
      });
      if (metaResp.ok) {
        const metaJson = (await metaResp.json()) as {url?: string};
        if (metaJson.url) return metaJson.url;
      }
    } catch {
      // try next transcoding
    }
  }
  return null;
}

function isFullValidSoundCloudTrack(track: SoundCloudTrackObject, queryRaw: string): boolean {
  if (!track.streamable || track.policy === 'SNIP') return false;
  if (!track.duration || track.duration < 75_000 || track.duration > 660_000) return false;
  if (track.full_duration && track.duration < track.full_duration * 0.85) return false;
  if (!track.media?.transcodings?.length) return false;

  const titleLower = (track.title || '').toLowerCase();
  const queryLower = queryRaw.toLowerCase();
  if (NON_SONG_TITLE_RE.test(titleLower) && !NON_SONG_TITLE_RE.test(queryLower)) {
    return false;
  }
  return true;
}

function scoreSoundCloudCandidate(
  track: SoundCloudTrackObject,
  cleanTitle: string,
  cleanArtist: string,
  expectedDurationSec?: number,
): number {
  const tTitle = normalizeMatchTokens(track.title || '');
  const tArtist = normalizeMatchTokens(track.user?.username || '');
  const qTitleTokens = normalizeMatchTokens(cleanTitle)
    .split(' ')
    .filter((w) => w.length >= 2);
  const qArtistTokens = normalizeMatchTokens(cleanArtist)
    .split(' ')
    .filter((w) => w.length >= 2);

  const combinedText = `${tTitle} ${tArtist}`;
  let titleHits = 0;
  for (const tok of qTitleTokens) {
    if (combinedText.includes(tok)) titleHits++;
  }
  // Must share meaningful title tokens unless title is super short
  if (qTitleTokens.length > 0 && titleHits === 0) {
    return -1000;
  }

  let score = qTitleTokens.length > 0 ? (titleHits / qTitleTokens.length) * 65 : 20;

  let artistHits = 0;
  for (const tok of qArtistTokens) {
    if (combinedText.includes(tok)) artistHits++;
  }
  if (qArtistTokens.length > 0) {
    score += (artistHits / qArtistTokens.length) * 30;
  }

  const rawTitle = track.title || '';
  const rawQuery = `${cleanArtist} ${cleanTitle}`;
  if (VARIANT_MISMATCH_RE.test(rawTitle) && !VARIANT_MISMATCH_RE.test(rawQuery)) {
    score -= 90;
  }

  const durSec = Math.round((track.duration || 0) / 1000);
  if (expectedDurationSec && expectedDurationSec >= 75 && expectedDurationSec <= 600) {
    const diff = Math.abs(durSec - expectedDurationSec);
    if (diff <= 15) score += 25;
    else if (diff <= 35) score += 12;
    else if (diff > 90) score -= 20;
  }

  score += Math.min(18, Math.log10((track.playback_count || 1) + 1) * 2.5);
  return score;
}

interface FullAudioMatch {
  streamUrl: string;
  durationSec: number;
  origin: 'direct-stream';
  matchedTitle?: string;
}

async function searchSoundCloudFullTrack(
  rawTitle: string,
  rawArtist: string,
  expectedDurationSec?: number,
): Promise<FullAudioMatch | null> {
  const cleaned = cleanSongMeta(rawTitle, rawArtist);
  if (cleaned.queries.length === 0) return null;

  let clientId = await getSoundCloudClientId();
  const runQuery = async (q: string): Promise<SoundCloudTrackObject[]> => {
    const url = `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(
      q,
    )}&client_id=${encodeURIComponent(clientId)}&limit=20`;
    let resp = await fetch(url, {signal: AbortSignal.timeout(6500)});
    if (resp.status === 401 || resp.status === 403) {
      clientId = await getSoundCloudClientId(true);
      resp = await fetch(
        `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(
          q,
        )}&client_id=${encodeURIComponent(clientId)}&limit=20`,
        {signal: AbortSignal.timeout(6500)},
      );
    }
    if (!resp.ok) return [];
    const json = (await resp.json()) as {collection?: SoundCloudTrackObject[]};
    return json.collection || [];
  };

  const seenTrackIds = new Set<number>();
  const validScored: Array<{track: SoundCloudTrackObject; score: number}> = [];

  for (const q of cleaned.queries.slice(0, 3)) {
    const batch = await runQuery(q);
    for (const t of batch) {
      if (t.id && seenTrackIds.has(t.id)) continue;
      if (t.id) seenTrackIds.add(t.id);
      if (!isFullValidSoundCloudTrack(t, `${rawTitle} ${rawArtist}`)) continue;
      const sc = scoreSoundCloudCandidate(t, cleaned.title, cleaned.artist, expectedDurationSec);
      if (sc > 10) {
        validScored.push({track: t, score: sc});
      }
    }
    // Stop early only once we already found a strong non-variant full-length match
    if (validScored.some((entry) => entry.score >= 55)) {
      break;
    }
  }

  validScored.sort((a, b) => b.score - a.score);

  for (const entry of validScored.slice(0, 5)) {
    const streamUrl = await resolveSoundCloudTranscodingUrl(entry.track, clientId);
    if (streamUrl) {
      return {
        streamUrl,
        durationSec: Math.max(75, Math.round((entry.track.duration || 180000) / 1000)),
        origin: 'direct-stream',
        matchedTitle: entry.track.title,
      };
    }
  }
  return null;
}

async function searchAudiusFullTrack(rawTitle: string, rawArtist: string): Promise<FullAudioMatch | null> {
  const cleaned = cleanSongMeta(rawTitle, rawArtist);
  const query = `${cleaned.artist} ${cleaned.title}`.trim();
  if (!query) return null;

  try {
    const resp = await fetch(
      `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(
        query,
      )}&app_name=plimaker`,
      {signal: AbortSignal.timeout(6000)},
    );
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        is_streamable?: boolean;
        user?: {name?: string};
      }>;
    };
    const titleTokens = normalizeMatchTokens(cleaned.title)
      .split(' ')
      .filter((w) => w.length >= 2);
    const match = (json.data || []).find((t) => {
      if (!t.id || !t.duration || t.duration < 75 || t.duration > 660) return false;
      if (t.is_streamable === false) return false;
      const candNorm = normalizeMatchTokens(`${t.title || ''} ${t.user?.name || ''}`);
      return titleTokens.length === 0 || titleTokens.some((tok) => candNorm.includes(tok));
    });
    if (!match?.id) return null;
    return {
      streamUrl: `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(
        match.id,
      )}/stream?app_name=plimaker`,
      durationSec: match.duration || 180,
      origin: 'direct-stream',
      matchedTitle: match.title,
    };
  } catch {
    return null;
  }
}

async function resolveFullAudioMatch(meta: {
  title: string;
  artist: string;
  sourceUrl?: string;
  directStreamUrl?: string;
  expectedDurationSec?: number;
}): Promise<FullAudioMatch | null> {
  if (meta.directStreamUrl) {
    return {
      streamUrl: meta.directStreamUrl,
      durationSec: meta.expectedDurationSec || 180,
      origin: 'direct-stream',
    };
  }

  // Direct SoundCloud URL resolution
  if (meta.sourceUrl && meta.sourceUrl.includes('soundcloud.com')) {
    try {
      const clientId = await getSoundCloudClientId();
      const res = await fetch(
        `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(
          meta.sourceUrl,
        )}&client_id=${encodeURIComponent(clientId)}`,
        {signal: AbortSignal.timeout(6500)},
      );
      if (res.ok) {
        const track = (await res.json()) as SoundCloudTrackObject;
        if (isFullValidSoundCloudTrack(track, meta.title)) {
          const streamUrl = await resolveSoundCloudTranscodingUrl(track, clientId);
          if (streamUrl) {
            return {
              streamUrl,
              durationSec: Math.max(75, Math.round((track.duration || 180000) / 1000)),
              origin: 'direct-stream',
              matchedTitle: track.title,
            };
          }
        }
      }
    } catch {
      // fall through to search
    }
  }

  const scMatch = await searchSoundCloudFullTrack(
    meta.title,
    meta.artist,
    meta.expectedDurationSec,
  ).catch(() => null);
  if (scMatch) return scMatch;

  return await searchAudiusFullTrack(meta.title, meta.artist);
}

async function fetchBufferWithLimit(url: string, maxBytes: number): Promise<{buffer: Buffer; contentType: string}> {
  await validateExternalUrl(url);
  const resp = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
    headers: {'User-Agent': 'SONA-Vault/1.0'},
  });
  if (!resp.ok) {
    throw new Error(`미디어 스트림 응답 오류 (${resp.status})`);
  }
  if (resp.url) {
    await validateExternalUrl(resp.url);
  }
  const contentType = resp.headers.get('content-type') || '';
  const reader = resp.body?.getReader();
  if (!reader) {
    const arr = Buffer.from(await resp.arrayBuffer());
    if (arr.byteLength > maxBytes) {
      throw new Error('파일 크기가 제한을 초과했습니다.');
    }
    return {buffer: arr, contentType};
  }

  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('미디어 크기가 제한을 초과했습니다.');
      }
      chunks.push(Buffer.from(value));
    }
  }
  return {buffer: Buffer.concat(chunks), contentType};
}

function sanitizeMetadataText(val: string, fallback: string): string {
  const cleaned = val.replace(/[\r\n\0]/g, ' ').trim().slice(0, 120);
  return cleaned || fallback;
}

async function transcodeBufferToMp3(
  inputBuffer: Buffer,
  inputExt: string,
  meta: {title: string; artist: string; album: string},
): Promise<{mp3Buffer: Buffer; durationSec: number}> {
  await fs.mkdir(TMP_ROOT, {recursive: true});
  const inPath = safeTempPath(inputExt);
  const outPath = safeTempPath('mp3');

  try {
    await fs.writeFile(inPath, inputBuffer);
    await execFileAsync(
      '/usr/bin/ffmpeg',
      [
        '-y',
        '-i',
        inPath,
        '-vn',
        '-acodec',
        'libmp3lame',
        '-b:a',
        '320k',
        '-compression_level',
        '0',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-id3v2_version',
        '3',
        '-metadata',
        `title=${sanitizeMetadataText(meta.title, 'Untitled Track')}`,
        '-metadata',
        `artist=${sanitizeMetadataText(meta.artist, 'Unknown Artist')}`,
        '-metadata',
        `album=${sanitizeMetadataText(meta.album, '플리제작소')}`,
        outPath,
      ],
      {timeout: 75000},
    );
    const mp3Buffer = await fs.readFile(outPath);
    const estDuration = Math.max(5, Math.round((mp3Buffer.byteLength * 8) / 320000));
    return {mp3Buffer, durationSec: estDuration};
  } finally {
    await Promise.allSettled([fs.unlink(inPath), fs.unlink(outPath)]);
  }
}

async function transcodeStreamUrlToMp3(
  streamUrl: string,
  meta: {title: string; artist: string; album: string},
  fallbackDurationSec: number,
): Promise<{mp3Buffer: Buffer; durationSec: number}> {
  await validateExternalUrl(streamUrl);
  await fs.mkdir(TMP_ROOT, {recursive: true});
  const outPath = safeTempPath('mp3');

  try {
    await execFileAsync(
      '/usr/bin/ffmpeg',
      [
        '-y',
        '-i',
        streamUrl,
        '-vn',
        '-acodec',
        'libmp3lame',
        '-b:a',
        '320k',
        '-compression_level',
        '0',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-id3v2_version',
        '3',
        '-metadata',
        `title=${sanitizeMetadataText(meta.title, 'Untitled Track')}`,
        '-metadata',
        `artist=${sanitizeMetadataText(meta.artist, 'Unknown Artist')}`,
        '-metadata',
        `album=${sanitizeMetadataText(meta.album, '플리제작소')}`,
        outPath,
      ],
      {timeout: 110000},
    );
    const mp3Buffer = await fs.readFile(outPath);
    if (mp3Buffer.byteLength < 100_000) {
      throw new Error('변환된 음원 길이가 너무 짧습니다.');
    }
    const estDuration = Math.max(
      fallbackDurationSec,
      Math.round((mp3Buffer.byteLength * 8) / 320000),
    );
    return {mp3Buffer, durationSec: estDuration};
  } finally {
    await Promise.allSettled([fs.unlink(outPath)]);
  }
}

interface LrcLibEntry {
  id: number;
  name?: string;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

interface ParsedLyricLine {
  timeSec: number;
  text: string;
}

function parseLrcText(lrc: string): ParsedLyricLine[] {
  if (!lrc) return [];
  const parsed: ParsedLyricLine[] = [];
  const timeTagRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(timeTagRe)];
    if (matches.length === 0) continue;
    const text = rawLine.replace(timeTagRe, '').trim();
    if (!text) continue;

    for (const m of matches) {
      const mins = Number(m[1]) || 0;
      const secs = Number(m[2]) || 0;
      const fracRaw = m[3] || '0';
      const frac =
        fracRaw.length === 3
          ? Number(fracRaw) / 1000
          : fracRaw.length === 2
            ? Number(fracRaw) / 100
            : Number(fracRaw) / 10;
      const timeSec = mins * 60 + secs + frac;
      if (Number.isFinite(timeSec)) {
        parsed.push({timeSec, text});
      }
    }
  }

  parsed.sort((a, b) => a.timeSec - b.timeSec);
  return parsed;
}

async function fetchLrcLibSearch(query: string): Promise<LrcLibEntry[]> {
  if (!query.trim()) return [];
  try {
    const url = `https://lrclib.net/api/search?q=${encodeURIComponent(query.trim())}`;
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'SonaVault-Lyrics/1.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data) ? (data as LrcLibEntry[]) : [];
  } catch {
    return [];
  }
}

async function fetchLrcLibExact(
  trackName: string,
  artistName: string,
  durationSec: number,
): Promise<LrcLibEntry | null> {
  if (!trackName.trim() || !artistName.trim()) return null;
  try {
    const params = new URLSearchParams({
      track_name: trackName.trim(),
      artist_name: artistName.trim(),
    });
    if (durationSec > 10) {
      params.set('duration', String(Math.round(durationSec)));
    }
    const resp = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
      headers: {
        'User-Agent': 'SonaVault-Lyrics/1.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as LrcLibEntry;
    return data && (data.syncedLyrics || data.plainLyrics || data.instrumental) ? data : null;
  } catch {
    return null;
  }
}

function mapLrcEntryToCandidate(entry: LrcLibEntry, sourceLabel = 'LRCLIB') {
  const syncedLines = entry.syncedLyrics ? parseLrcText(entry.syncedLyrics) : [];
  const hasSynced = syncedLines.length >= 3;
  const plainText = (entry.plainLyrics || '').trim() || syncedLines.map((l) => l.text).join('\n');
  const lines: ParsedLyricLine[] = hasSynced
    ? syncedLines
    : plainText
        .split(/\r?\n/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((text) => ({timeSec: -1, text}));

  return {
    id: String(entry.id),
    synced: hasSynced,
    lines,
    plainText,
    source: sourceLabel,
    matchedTitle: entry.trackName || entry.name || '',
    matchedArtist: entry.artistName || '',
    duration: typeof entry.duration === 'number' ? Math.round(entry.duration) : 0,
    instrumental: Boolean(entry.instrumental && !plainText && !hasSynced),
  };
}

async function fetchLyricsPayload(opts: {
  title: string;
  artist: string;
  manualQuery: string;
  durationSec: number;
}) {
  const cleaned = cleanSongMeta(opts.title || opts.manualQuery, opts.artist);
  const queryList: string[] = [];
  if (opts.manualQuery) {
    queryList.push(opts.manualQuery);
  }
  for (const q of cleaned.queries) {
    if (!queryList.includes(q)) queryList.push(q);
  }
  if (opts.title && !queryList.includes(opts.title)) {
    queryList.push(opts.title);
  }

  const exactPromise =
    !opts.manualQuery && cleaned.title && cleaned.artist
      ? fetchLrcLibExact(cleaned.title, cleaned.artist, opts.durationSec)
      : Promise.resolve(null);

  const searchPromises = queryList.slice(0, 2).map((q) => fetchLrcLibSearch(q));
  const [exactMatch, ...searchBatches] = await Promise.all([exactPromise, ...searchPromises]);

  let pool: LrcLibEntry[] = [];
  if (exactMatch) pool.push(exactMatch);
  for (const batch of searchBatches) {
    pool.push(...batch);
  }

  // Fallback extra query if first 2 yielded nothing
  if (pool.length === 0 && queryList[2]) {
    pool.push(...(await fetchLrcLibSearch(queryList[2])));
  }

  const seenIds = new Set<number>();
  const deduped = pool.filter((item) => {
    if (!item || typeof item.id !== 'number') return false;
    if (seenIds.has(item.id)) return false;
    seenIds.add(item.id);
    return Boolean(item.syncedLyrics || item.plainLyrics || item.instrumental);
  });

  const targetTitleTokens = normalizeMatchTokens(opts.manualQuery || cleaned.title)
    .split(' ')
    .filter((w) => w.length >= 2);
  const targetArtistTokens = normalizeMatchTokens(cleaned.artist)
    .split(' ')
    .filter((w) => w.length >= 2);
  const queryWantsVariant = VARIANT_MISMATCH_RE.test(opts.manualQuery || opts.title);

  const scored = deduped
    .map((entry) => {
      const cTitle = normalizeMatchTokens(entry.trackName || entry.name || '');
      const cArtist = normalizeMatchTokens(entry.artistName || '');
      const syncedLines = entry.syncedLyrics ? parseLrcText(entry.syncedLyrics) : [];
      const hasSynced = syncedLines.length >= 3;
      const hasPlain = Boolean(entry.plainLyrics?.trim());

      let score = 0;
      if (exactMatch && entry.id === exactMatch.id) score += 20;
      if (hasSynced) score += 35;
      else if (hasPlain) score += 10;
      if (entry.instrumental && !hasSynced && !hasPlain) score -= 40;

      for (const tok of targetTitleTokens) {
        if (cTitle.includes(tok)) score += 12;
      }
      for (const tok of targetArtistTokens) {
        if (cArtist.includes(tok) || cTitle.includes(tok)) score += 10;
      }
      if (opts.durationSec > 10 && typeof entry.duration === 'number' && entry.duration > 10) {
        const diff = Math.abs(entry.duration - opts.durationSec);
        if (diff <= 4) score += 22;
        else if (diff <= 10) score += 10;
        else if (diff > 35) score -= 12;
      }
      if (!queryWantsVariant && VARIANT_MISMATCH_RE.test(`${entry.trackName || ''} ${entry.albumName || ''}`)) {
        score -= 18;
      }

      return {entry, score};
    })
    .sort((a, b) => b.score - a.score);

  const mappedCandidates = scored
    .slice(0, 6)
    .map(({entry}) => mapLrcEntryToCandidate(entry, 'LRCLIB'));

  if (mappedCandidates.length > 0) {
    const primary = mappedCandidates[0];
    return {
      found: true,
      synced: primary.synced,
      lines: primary.lines,
      plainText: primary.plainText,
      source: primary.source,
      matchedTitle: primary.matchedTitle,
      matchedArtist: primary.matchedArtist,
      instrumental: primary.instrumental,
      fetchedAt: Date.now(),
      candidates: mappedCandidates,
    };
  }

  // Fallback to Lyrics.ovh for plain English/global lyrics
  if (cleaned.artist && cleaned.title) {
    try {
      const resp = await fetch(
        `https://api.lyrics.ovh/v1/${encodeURIComponent(cleaned.artist)}/${encodeURIComponent(cleaned.title)}`,
        {signal: AbortSignal.timeout(4000)},
      );
      if (resp.ok) {
        const data = (await resp.json()) as {lyrics?: string};
        const plain = (data?.lyrics || '').trim();
        if (plain.length > 20) {
          const lines = plain
            .split(/\r?\n/)
            .map((t) => t.trim())
            .filter(Boolean)
            .map((text) => ({timeSec: -1, text}));
          return {
            found: true,
            synced: false,
            lines,
            plainText: plain,
            source: 'Lyrics.ovh',
            matchedTitle: cleaned.title,
            matchedArtist: cleaned.artist,
            instrumental: false,
            fetchedAt: Date.now(),
            candidates: [],
          };
        }
      }
    } catch {
      // ignore fallback errors
    }
  }

  return {
    found: false,
    synced: false,
    lines: [],
    plainText: '',
    source: 'none',
    matchedTitle: cleaned.title || opts.title,
    matchedArtist: cleaned.artist || opts.artist,
    instrumental: false,
    fetchedAt: Date.now(),
    candidates: [],
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit: '2mb'}));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {fileSize: 80 * 1024 * 1024},
  });

  app.get('/api/health', (_req, res) => {
    res.json({ok: true});
  });

  // Search music across YouTube, YouTube Music, Melon, iTunes, and Deezer
  app.get('/api/search-music', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    if (!q.trim()) {
      res.status(400).json({error: '검색어를 입력해주세요.'});
      return;
    }
    try {
      const items = await searchMusicCatalog(q);
      res.json({items});
    } catch {
      res.status(502).json({error: '음악 검색 중 일시적인 오류가 발생했습니다.'});
    }
  });

  // Fetch time-synced LRC or plain lyrics via LRCLIB + Lyrics.ovh fallback
  app.get('/api/lyrics', async (req, res) => {
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const rawArtist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
    const manualQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const durationSec = Math.max(0, Number(req.query.durationSec) || 0);

    if (!rawTitle && !manualQuery) {
      res.status(400).json({error: '곡 제목 또는 검색어를 입력해주세요.'});
      return;
    }

    try {
      const result = await fetchLyricsPayload({
        title: rawTitle,
        artist: rawArtist,
        manualQuery,
        durationSec,
      });
      res.json(result);
    } catch {
      res.status(502).json({error: '가사를 불러오는 중 오류가 발생했습니다.'});
    }
  });

  // Discover ~10 verified full-length similar-style tracks based on seed tracks
  app.post('/api/recommend-similar', async (req, res) => {
    const seeds = Array.isArray(req.body?.seeds)
      ? (req.body.seeds as Array<{title?: string; artist?: string; videoId?: string}>)
      : [];
    const excludeVideoIds = new Set<string>(
      Array.isArray(req.body?.excludeVideoIds) ? req.body.excludeVideoIds : [],
    );
    const excludeTitles = new Set<string>(
      Array.isArray(req.body?.excludeTitles)
        ? (req.body.excludeTitles as string[]).map((t) => normalizeMatchTokens(t))
        : [],
    );
    const targetCount = Math.min(30, Math.max(1, Number(req.body?.count) || 10));

    if (seeds.length === 0) {
      res.status(400).json({error: '기준이 될 곡을 최소 1곡 이상 선택해주세요.'});
      return;
    }

    try {
      const seedSlice = seeds.slice(0, 4);
      const seedCombinedText = seedSlice.map((s) => `${s.title || ''} ${s.artist || ''}`).join(' ');

      // Resolve missing videoIds for non-YouTube seeds (Melon, Spotify, local, catalog)
      const resolvedVideoIds: string[] = [];
      for (const s of seedSlice) {
        if (s.videoId) {
          excludeVideoIds.add(s.videoId);
          resolvedVideoIds.push(s.videoId);
        } else if (s.title) {
          const cleanSeedQuery = `${s.title} ${s.artist || ''}`.trim();
          const ytMatches = await searchYouTubeResults(cleanSeedQuery, 'youtube_music').catch(
            () => [],
          );
          if (ytMatches[0]?.videoId) {
            excludeVideoIds.add(ytMatches[0].videoId);
            resolvedVideoIds.push(ytMatches[0].videoId);
          }
        }
        if (s.title) {
          excludeTitles.add(normalizeMatchTokens(s.title));
        }
      }

      // Fetch YouTube similarity radio mixes in parallel
      const mixResults = await Promise.allSettled(
        resolvedVideoIds.map((vid) => fetchYouTubeRadioMix(vid)),
      );

      const candidatePool: FederatedSearchItem[] = [];
      const seenIds = new Set<string>();
      const seenNormTitles = new Set<string>();

      const addCandidate = (item: FederatedSearchItem) => {
        if (item.videoId && (excludeVideoIds.has(item.videoId) || seenIds.has(item.videoId))) {
          return;
        }
        // Reject compilations, highlights, teasers, karaoke, 1-hour loops, and long mixes
        if (item.durationSec && (item.durationSec < 75 || item.durationSec > 660)) {
          return;
        }
        if (
          NON_SONG_TITLE_RE.test(item.title) ||
          (VARIANT_MISMATCH_RE.test(item.title) && !VARIANT_MISMATCH_RE.test(seedCombinedText))
        ) {
          return;
        }
        const normT = normalizeMatchTokens(item.title);
        if (normT && (excludeTitles.has(normT) || seenNormTitles.has(normT))) {
          return;
        }
        if (item.videoId) seenIds.add(item.videoId);
        if (normT) seenNormTitles.add(normT);
        candidatePool.push(item);
      };

      // Interleave candidates from each seed's radio mix
      const mixLists = mixResults
        .filter((r): r is PromiseFulfilledResult<FederatedSearchItem[]> => r.status === 'fulfilled')
        .map((r) => r.value);

      const maxMixLen = Math.max(0, ...mixLists.map((l) => l.length));
      for (let i = 0; i < maxMixLen; i++) {
        for (const list of mixLists) {
          if (list[i]) addCandidate(list[i]);
        }
      }

      // Supplement from YouTube Music individual song searches if pool needs more tracks (especially for 15~30 track counts)
      if (candidatePool.length < targetCount + 8) {
        const fallbackQueries: string[] = [];
        for (const seed of seedSlice) {
          if (seed.artist) {
            fallbackQueries.push(`${seed.artist} 대표곡`);
            if (targetCount > 12) {
              fallbackQueries.push(`${seed.artist} 비슷한 노래`);
            }
          } else if (seed.title) {
            fallbackQueries.push(`${seed.title} 비슷한 노래`);
          }
        }
        const uniqueQueries = Array.from(new Set(fallbackQueries)).slice(0, 6);
        for (const fallbackQuery of uniqueQueries) {
          if (candidatePool.length >= targetCount + 12) break;
          const extra = await searchYouTubeResults(fallbackQuery, 'youtube_music').catch(() => []);
          for (const item of extra) {
            addCandidate(item);
          }
        }
      }

      // Verify in small batches that each recommended track has a genuine full-length audio stream (>= 75s, NOT 30s highlight or synth)
      const verifiedItems: FederatedSearchItem[] = [];
      for (let i = 0; i < candidatePool.length && verifiedItems.length < targetCount; i += 5) {
        const batch = candidatePool.slice(i, i + 5);
        const checks = await Promise.allSettled(
          batch.map(async (item) => {
            const match = await resolveFullAudioMatch({
              title: item.title,
              artist: item.artist,
              sourceUrl: item.externalUrl,
              expectedDurationSec: item.durationSec,
            });
            if (!match) return null;
            return {
              ...item,
              durationSec: match.durationSec,
            };
          }),
        );
        for (const resItem of checks) {
          if (resItem.status === 'fulfilled' && resItem.value) {
            verifiedItems.push(resItem.value);
            if (verifiedItems.length >= targetCount) break;
          }
        }
      }

      res.json({items: verifiedItems});
    } catch {
      res.status(500).json({error: '유사 스타일 곡 추천 중 오류가 발생했습니다.'});
    }
  });

  // Discover verified full-length songs matching a user's theme/mood/situation prompt (works with zero saved songs)
  app.post('/api/recommend-by-theme', async (req, res) => {
    const rawTheme = typeof req.body?.theme === 'string' ? req.body.theme.trim() : '';
    const excludeVideoIds = new Set<string>(
      Array.isArray(req.body?.excludeVideoIds) ? req.body.excludeVideoIds : [],
    );
    const excludeTitles = new Set<string>(
      Array.isArray(req.body?.excludeTitles)
        ? (req.body.excludeTitles as string[]).map((t) => normalizeMatchTokens(t))
        : [],
    );
    const targetCount = Math.min(30, Math.max(1, Number(req.body?.count) || 10));

    if (!rawTheme) {
      res.status(400).json({error: '원하는 플레이리스트 테마를 입력해주세요.'});
      return;
    }

    try {
      const cleanedTheme =
        rawTheme
          .replace(/플레이리스트|플리|추천해줘|만들어줘|틀어줘|들려줘|모음/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || rawTheme;

      const themeLower = cleanedTheme.toLowerCase();
      const themeAllowsVariant = VARIANT_MISMATCH_RE.test(cleanedTheme);
      const ytQueries: string[] = [cleanedTheme, `${cleanedTheme} 가사`];
      const deezerQueries: string[] = [cleanedTheme];

      const keywordHints: Array<{test: RegExp; yt: string[]; deezer: string[]}> = [
        {
          test: /비|장마|빗소리|우천|rain/i,
          yt: ['비 오는 날 감성 발라드', '비 오는 날 듣기 좋은 노래'],
          deezer: ['비 오는 날', 'rainy day ballad'],
        },
        {
          test: /새벽|밤|심야|night|midnight/i,
          yt: ['새벽 감성 발라드', '새벽 감성 인디 노래'],
          deezer: ['새벽 감성', 'midnight chill'],
        },
        {
          test: /드라이브|차|여행|drive|road/i,
          yt: ['드라이브 시티팝 노래', '드라이브 신나는 노래'],
          deezer: ['드라이브', 'night drive pop'],
        },
        {
          test: /운동|헬스|러닝|런닝|workout|gym|run/i,
          yt: ['운동 신나는 팝송', '헬스 댄스 히트곡'],
          deezer: ['workout', 'gym pop'],
        },
        {
          test: /카페|공부|집중|독서|작업|study|cafe|chill/i,
          yt: ['카페 감성 인디 노래', '잔잔한 어쿠스틱 팝송'],
          deezer: ['cafe chill', 'acoustic chill'],
        },
        {
          test: /신나|텐션|파티|댄스|기분전환|party|dance|upbeat|케이팝|k-?pop/i,
          yt: ['신나는 케이팝 댄스', '텐션 업 팝송'],
          deezer: ['k-pop dance', 'upbeat pop hits'],
        },
        {
          test: /이별|슬픈|우울|눈물|아픈|sad|breakup|발라드/i,
          yt: ['감성 이별 발라드', '슬픈 발라드 노래'],
          deezer: ['감성 발라드', 'sad ballad'],
        },
        {
          test: /여름|바다|휴가|청량|summer/i,
          yt: ['여름 청량한 노래', '시원한 여름 댄스'],
          deezer: ['summer hits', 'summer pop'],
        },
        {
          test: /겨울|눈|크리스마스|포근|winter/i,
          yt: ['겨울 감성 발라드', '포근한 겨울 노래'],
          deezer: ['winter ballad', 'cozy winter'],
        },
        {
          test: /잠|수면|힐링|휴식|위로|sleep|heal/i,
          yt: ['잔잔한 힐링 어쿠스틱', '위로되는 감성 노래'],
          deezer: ['healing acoustic', 'sleep chill'],
        },
        {
          test: /시티팝|레트로|90년대|2000년대|추억|city\s*pop|retro/i,
          yt: ['시티팝 노래', '추억의 명곡 발라드'],
          deezer: ['city pop', '90s kpop'],
        },
        {
          test: /밴드|락|록|인디|band|rock|indie/i,
          yt: ['청량한 인디 밴드', '감성 한국 밴드'],
          deezer: ['indie band', 'korean indie'],
        },
        {
          test: /힙합|랩|hiphop|hip\s*hop|rap|r&b|알앤비/i,
          yt: ['감성 알앤비 노래', '트렌디 힙합 알앤비'],
          deezer: ['r&b chill', 'korean hip hop'],
        },
      ];

      for (const entry of keywordHints) {
        if (entry.test.test(themeLower)) {
          ytQueries.push(...entry.yt);
          deezerQueries.push(...entry.deezer);
        }
      }

      const uniqueYtQueries = Array.from(new Set(ytQueries.map((q) => q.trim()).filter(Boolean))).slice(0, 4);
      const uniqueDeezerQueries = Array.from(new Set(deezerQueries.map((q) => q.trim()).filter(Boolean)));

      const [ytBatches, deezerTracks] = await Promise.all([
        Promise.allSettled(uniqueYtQueries.map((q) => searchYouTubeResults(q, 'youtube_song'))),
        searchDeezerThemeTracks(uniqueDeezerQueries).catch(() => [] as FederatedSearchItem[]),
      ]);

      const candidatePool: FederatedSearchItem[] = [];
      const seenIds = new Set<string>();
      const seenNormTitles = new Set<string>();

      const addCandidate = (rawItem: FederatedSearchItem) => {
        if (rawItem.videoId && (excludeVideoIds.has(rawItem.videoId) || seenIds.has(rawItem.videoId))) {
          return;
        }
        if (rawItem.durationSec && (rawItem.durationSec < 75 || rawItem.durationSec > 660)) {
          return;
        }
        if (
          NON_SONG_TITLE_RE.test(rawItem.title) ||
          (VARIANT_MISMATCH_RE.test(rawItem.title) && !themeAllowsVariant)
        ) {
          return;
        }

        // Clean YouTube titles/artists ("Artist - Song [Lyrics]") so downstream matching & UI display stay crisp
        const cleaned =
          rawItem.platform === 'youtube' || rawItem.platform === 'youtube_music'
            ? cleanSongMeta(rawItem.title, rawItem.artist)
            : null;
        const item: FederatedSearchItem = cleaned
          ? {...rawItem, title: cleaned.title, artist: cleaned.artist}
          : rawItem;

        const normT = normalizeMatchTokens(item.title);
        if (normT && (excludeTitles.has(normT) || seenNormTitles.has(normT))) {
          return;
        }
        if (item.videoId) seenIds.add(item.videoId);
        if (normT) seenNormTitles.add(normT);
        candidatePool.push(item);
      };

      const ytLists = ytBatches
        .filter((r): r is PromiseFulfilledResult<FederatedSearchItem[]> => r.status === 'fulfilled')
        .map((r) => r.value);

      const maxLen = Math.max(deezerTracks.length, ...ytLists.map((l) => l.length));
      for (let i = 0; i < maxLen; i++) {
        for (const list of ytLists) {
          if (list[i]) addCandidate(list[i]);
        }
        if (deezerTracks[i]) addCandidate(deezerTracks[i]);
      }

      // Expand using YouTube radio mixes from discovered song videoIds for cohesive flow
      const seedVideoIds = candidatePool
        .map((c) => c.videoId)
        .filter((id): id is string => Boolean(id))
        .slice(0, 3);

      if (seedVideoIds.length > 0 && candidatePool.length < targetCount + 16) {
        const mixResults = await Promise.allSettled(
          seedVideoIds.map((vid) => fetchYouTubeRadioMix(vid)),
        );
        const mixLists = mixResults
          .filter((r): r is PromiseFulfilledResult<FederatedSearchItem[]> => r.status === 'fulfilled')
          .map((r) => r.value);
        const maxMixLen = Math.max(0, ...mixLists.map((l) => l.length));
        for (let i = 0; i < maxMixLen; i++) {
          for (const list of mixLists) {
            if (list[i]) addCandidate(list[i]);
          }
        }
      }

      // Verify genuine full-length audio streams (>= 75s, NO 30s highlight or synth)
      const verifiedItems: FederatedSearchItem[] = [];
      for (let i = 0; i < candidatePool.length && verifiedItems.length < targetCount; i += 5) {
        const batch = candidatePool.slice(i, i + 5);
        const checks = await Promise.allSettled(
          batch.map(async (item) => {
            const match = await resolveFullAudioMatch({
              title: item.title,
              artist: item.artist,
              sourceUrl: item.externalUrl,
              expectedDurationSec: item.durationSec,
            });
            if (!match) return null;
            return {
              ...item,
              durationSec: match.durationSec,
            };
          }),
        );
        for (const resItem of checks) {
          if (resItem.status === 'fulfilled' && resItem.value) {
            verifiedItems.push(resItem.value);
            if (verifiedItems.length >= targetCount) break;
          }
        }
      }

      res.json({items: verifiedItems});
    } catch {
      res.status(500).json({error: '테마 맞춤 플레이리스트 추천 중 오류가 발생했습니다.'});
    }
  });

  // Resolve any YouTube, YouTube Music, Melon, Spotify, or generic video/audio link
  app.post('/api/resolve-link', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    if (!rawUrl) {
      res.status(400).json({error: '링크 주소를 입력해주세요.'});
      return;
    }

    try {
      const parsed = await validateExternalUrl(rawUrl);
      const {platform, videoId, spotifyTrackId} = detectPlatform(parsed);

      let title = '';
      let artist = '';
      let album = 'Single';
      let artworkUrl = '';
      let durationSec = 180;
      let directStreamUrl = '';
      let previewUrl = '';

      if (platform === 'direct_media') {
        directStreamUrl = parsed.toString();
        const rawName = decodeURIComponent(path.basename(parsed.pathname) || 'Audio Track');
        title = rawName.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ');
        artist = parsed.hostname;
      } else if ((platform === 'youtube' || platform === 'youtube_music') && videoId) {
        const canonical = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
        try {
          const oembedResp = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`,
            {signal: AbortSignal.timeout(6000)},
          );
          if (oembedResp.ok) {
            const data = (await oembedResp.json()) as {
              title?: string;
              author_name?: string;
              thumbnail_url?: string;
            };
            title = data.title || '';
            artist = (data.author_name || '').replace(/ - Topic$/i, '');
            artworkUrl = data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
          }
        } catch {
          artworkUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        }
      } else if (platform === 'spotify') {
        try {
          const oembedResp = await fetch(
            `https://open.spotify.com/oembed?url=${encodeURIComponent(parsed.toString())}`,
            {signal: AbortSignal.timeout(6000)},
          );
          if (oembedResp.ok) {
            const data = (await oembedResp.json()) as {
              title?: string;
              thumbnail_url?: string;
            };
            title = data.title || '';
            artworkUrl = data.thumbnail_url || '';
          }
        } catch {
          // fallback to HTML below
        }
      } else if (platform === 'soundcloud') {
        try {
          const oembedResp = await fetch(
            `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(parsed.toString())}`,
            {signal: AbortSignal.timeout(6000)},
          );
          if (oembedResp.ok) {
            const data = (await oembedResp.json()) as {
              title?: string;
              author_name?: string;
              thumbnail_url?: string;
            };
            title = data.title || '';
            artist = data.author_name || '';
            artworkUrl = data.thumbnail_url || '';
          }
        } catch {
          // fallback
        }
      }

      // Inspect HTML OpenGraph / direct media tags if metadata is still incomplete
      if (!title || platform === 'melon' || platform === 'web_video') {
        try {
          const headOrGet = await fetch(parsed.toString(), {
            redirect: 'follow',
            signal: AbortSignal.timeout(7000),
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
              'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
            },
          });
          if (headOrGet.url) {
            await validateExternalUrl(headOrGet.url);
          }
          const ctype = (headOrGet.headers.get('content-type') || '').toLowerCase();
          if (ctype.startsWith('audio/') || ctype.startsWith('video/')) {
            directStreamUrl = headOrGet.url || parsed.toString();
            const base = decodeURIComponent(path.basename(parsed.pathname) || 'Media Stream');
            if (!title) title = base.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ');
          } else if (ctype.includes('text/html')) {
            const html = (await headOrGet.text()).slice(0, 400_000);
            const ogTitle = extractMetaTag(html, 'og:title');
            const ogImage = extractMetaTag(html, 'og:image');
            const ogDesc = extractMetaTag(html, 'og:description');
            const ogAudio = extractMetaTag(html, 'og:audio') || extractMetaTag(html, 'og:audio:secure_url');
            const ogVideo = extractMetaTag(html, 'og:video:url') || extractMetaTag(html, 'og:video');
            const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);

            if (!title) {
              title = ogTitle || (titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]) : '');
            }
            if (!artworkUrl && ogImage) {
              artworkUrl = ogImage;
            }
            if (!artist && ogDesc) {
              const melonArtist = ogDesc.match(/^([^,|·-]+?)\s*[-·|]/);
              if (melonArtist?.[1]) {
                artist = melonArtist[1].trim();
              }
            }
            if (!directStreamUrl && ogAudio && /^https?:\/\//i.test(ogAudio)) {
              directStreamUrl = ogAudio;
            } else if (
              !directStreamUrl &&
              ogVideo &&
              /^https?:\/\//i.test(ogVideo) &&
              /\.(mp4|webm|m4a|mp3)/i.test(ogVideo)
            ) {
              directStreamUrl = ogVideo;
            }
          }
        } catch {
          // continue gracefully with extracted URL details
        }
      }

      // Clean up platform suffixes from title
      title = title
        .replace(/\s*-\s*YouTube(\s+Music)?$/i, '')
        .replace(/\s*\|\s*Melon.*$/i, '')
        .replace(/\s*-\s*Spotify$/i, '')
        .trim();

      if (!title) {
        title = videoId
          ? `YouTube Track (${videoId})`
          : spotifyTrackId
            ? `Spotify Track (${spotifyTrackId})`
            : decodeURIComponent(path.basename(parsed.pathname) || parsed.hostname);
      }

      // Parse "Artist - Song" patterns if artist is empty
      if (!artist && title.includes(' - ')) {
        const [left, ...rest] = title.split(' - ');
        if (left.trim() && rest.join(' - ').trim()) {
          artist = left.trim();
          title = rest.join(' - ').trim();
        }
      }
      if (!artist) {
        artist =
          platform === 'melon'
            ? 'Melon Link'
            : platform === 'spotify'
              ? 'Spotify Link'
              : platform === 'youtube' || platform === 'youtube_music'
                ? 'YouTube Creator'
                : parsed.hostname;
      }

      // Try catalog preview match when no direct media stream exists
      if (!directStreamUrl) {
        const cleanQuery = `${title.replace(/\[[^\]]*\]|\([^)]*(official|mv|lyrics|audio|live)[^)]*\)/gi, '').trim()} ${
          artist.includes('Link') || artist.includes('Creator') ? '' : artist
        }`.trim();
        if (cleanQuery.length >= 2) {
          const matches = await searchMusicCatalog(cleanQuery);
          const previewCandidate = matches.find((m) => m.previewUrl) || matches[0];
          if (previewCandidate) {
            if (previewCandidate.previewUrl) previewUrl = previewCandidate.previewUrl;
            if (!artworkUrl && previewCandidate.artworkUrl) artworkUrl = previewCandidate.artworkUrl;
            if (previewCandidate.album) album = previewCandidate.album;
            if (previewCandidate.durationSec) durationSec = previewCandidate.durationSec;
          }
        }
      }

      res.json({
        title,
        artist,
        album,
        platform,
        sourceUrl: parsed.toString(),
        artworkUrl,
        durationSec,
        videoId,
        spotifyTrackId,
        directStreamUrl: directStreamUrl || undefined,
        previewUrl: previewUrl || undefined,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '링크 정보를 불러오지 못했습니다.';
      res.status(400).json({error: message});
    }
  });

  // Extract genuine full-length MP3 bytes for offline encrypted storage (NO 30s highlights, NO synth fallback)
  app.post('/api/extract-mp3', async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title : 'Untitled Track';
    const artist = typeof req.body?.artist === 'string' ? req.body.artist : 'Unknown Artist';
    const album = typeof req.body?.album === 'string' ? req.body.album : '플리제작소';
    const sourceUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : '';
    const directStreamUrl = typeof req.body?.directStreamUrl === 'string' ? req.body.directStreamUrl : '';
    const expectedDurationSec = Number(req.body?.durationSec) || 180;

    try {
      const fullMatch = await resolveFullAudioMatch({
        title,
        artist,
        sourceUrl,
        directStreamUrl,
        expectedDurationSec,
      });

      if (!fullMatch) {
        res.status(422).json({
          error: `"${title}" 곡의 정식 전체 음원을 찾지 못했습니다. (30초 하이라이트 및 합성음은 제외됨)`,
        });
        return;
      }

      let mp3Buffer: Buffer;
      let durationSec = fullMatch.durationSec;

      try {
        const transcoded = await transcodeStreamUrlToMp3(
          fullMatch.streamUrl,
          {title, artist, album},
          fullMatch.durationSec,
        );
        mp3Buffer = transcoded.mp3Buffer;
        durationSec = transcoded.durationSec;
      } catch {
        // Fallback: buffer fetch for direct progressive streams
        const {buffer, contentType} = await fetchBufferWithLimit(
          fullMatch.streamUrl,
          65 * 1024 * 1024,
        );
        let ext = 'm4a';
        if (contentType.includes('mpeg') || fullMatch.streamUrl.endsWith('.mp3')) ext = 'mp3';
        else if (contentType.includes('mp4') || fullMatch.streamUrl.endsWith('.mp4')) ext = 'mp4';
        else if (contentType.includes('webm') || fullMatch.streamUrl.endsWith('.webm')) ext = 'webm';
        else if (contentType.includes('wav')) ext = 'wav';
        else if (contentType.includes('ogg')) ext = 'ogg';

        const transcoded = await transcodeBufferToMp3(buffer, ext, {title, artist, album});
        mp3Buffer = transcoded.mp3Buffer;
        durationSec = transcoded.durationSec;
      }

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('X-Audio-Origin', 'direct-stream');
      res.setHeader('X-Audio-Duration', String(durationSec));
      res.setHeader('X-Audio-Bitrate', '320');
      res.send(mp3Buffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '전체 음원 MP3 변환에 실패했습니다.';
      res.status(422).json({error: msg});
    }
  });

  // Transcode user-uploaded video or audio file into 320kbps highest-quality MP3 via ffmpeg
  app.post('/api/transcode-file', upload.single('file'), async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({error: '변환할 영상 또는 오디오 파일을 선택해주세요.'});
      return;
    }

    const title = typeof req.body?.title === 'string' && req.body.title.trim()
      ? req.body.title.trim()
      : file.originalname.replace(/\.[a-z0-9]+$/i, '');
    const artist = typeof req.body?.artist === 'string' && req.body.artist.trim()
      ? req.body.artist.trim()
      : 'Local Media';
    const album = typeof req.body?.album === 'string' && req.body.album.trim()
      ? req.body.album.trim()
      : '플리제작소';

    const rawExt = path.extname(file.originalname).replace('.', '').toLowerCase() || 'mp4';
    try {
      const {mp3Buffer, durationSec} = await transcodeBufferToMp3(file.buffer, rawExt, {
        title,
        artist,
        album,
      });
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('X-Audio-Origin', 'local-transcode');
      res.setHeader('X-Audio-Duration', String(durationSec));
      res.setHeader('X-Audio-Bitrate', '320');
      res.send(mp3Buffer);
    } catch {
      res.status(400).json({error: '지원되지 않는 미디어 형식이거나 변환에 실패했습니다.'});
    }
  });

  // OAuth status endpoint
  app.get('/api/oauth/status', (req, res) => {
    const sid = getOrCreateSessionId(req, res);
    const session = oauthSessions.get(sid);
    res.json({
      youtubeConfigured: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
      spotifyConfigured: Boolean(process.env.SPOTIFY_CLIENT_ID),
      youtubeConnected: Boolean(session?.youtubeToken),
      spotifyConnected: Boolean(session?.spotifyToken),
      appUrl: APP_URL,
    });
  });

  // YouTube OAuth URL & Callback
  app.get('/api/oauth/youtube/url', (req, res) => {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId || !process.env.GOOGLE_CLIENT_SECRET) {
      res.status(400).json({
        error: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET 환경 변수가 설정되지 않았습니다.',
      });
      return;
    }
    const sid = getOrCreateSessionId(req, res);
    const state = crypto.randomBytes(16).toString('hex');
    oauthStates.set(state, {provider: 'youtube', sid, expiresAt: Date.now() + 10 * 60 * 1000});

    const redirectUri = `${APP_URL}/api/oauth/youtube/callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/youtube',
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    res.json({url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`});
  });

  app.get(['/api/oauth/youtube/callback', '/api/oauth/youtube/callback/'], async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const savedState = oauthStates.get(state);
    oauthStates.delete(state);

    if (!code || !savedState || savedState.provider !== 'youtube' || savedState.expiresAt < Date.now()) {
      res.status(400).send('YouTube OAuth 인증 검증에 실패했습니다.');
      return;
    }

    try {
      const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({
          code,
          client_id: process.env.GOOGLE_CLIENT_ID || '',
          client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
          redirect_uri: `${APP_URL}/api/oauth/youtube/callback`,
          grant_type: 'authorization_code',
        }),
      });
      const tokenJson = (await tokenResp.json()) as {access_token?: string};
      if (!tokenResp.ok || !tokenJson.access_token) {
        res.status(400).send('YouTube 액세스 토큰 발급에 실패했습니다.');
        return;
      }

      const session = oauthSessions.get(savedState.sid) || {createdAt: Date.now()};
      session.youtubeToken = tokenJson.access_token;
      oauthSessions.set(savedState.sid, session);

      res.send(`<!doctype html><html><body><script>
        if (window.opener) {
          window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', provider: 'youtube' }, '*');
          window.close();
        } else {
          window.location.href = '/';
        }
      </script><p>YouTube 계정 연동이 완료되었습니다. 이 창을 닫아주세요.</p></body></html>`);
    } catch {
      res.status(500).send('YouTube 연동 처리 중 오류가 발생했습니다.');
    }
  });

  // Spotify OAuth URL & Callback (supports both Client Secret and secretless PKCE)
  app.get('/api/oauth/spotify/url', (req, res) => {
    const clientId = process.env.SPOTIFY_CLIENT_ID;
    if (!clientId) {
      res.status(400).json({
        error: 'SPOTIFY_CLIENT_ID 환경 변수가 설정되지 않았습니다.',
      });
      return;
    }
    const sid = getOrCreateSessionId(req, res);
    const state = crypto.randomBytes(16).toString('hex');
    const hasSecret = Boolean(process.env.SPOTIFY_CLIENT_SECRET);
    const codeVerifier = hasSecret ? undefined : crypto.randomBytes(32).toString('base64url');
    const codeChallenge = codeVerifier
      ? crypto.createHash('sha256').update(codeVerifier).digest('base64url')
      : undefined;

    oauthStates.set(state, {
      provider: 'spotify',
      sid,
      codeVerifier,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    const redirectUri = `${APP_URL}/api/oauth/spotify/callback`;
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: 'playlist-modify-public playlist-modify-private ugc-image-upload',
      state,
      ...(codeChallenge
        ? {code_challenge_method: 'S256', code_challenge: codeChallenge}
        : {}),
    });
    res.json({url: `https://accounts.spotify.com/authorize?${params.toString()}`});
  });

  app.get(['/api/oauth/spotify/callback', '/api/oauth/spotify/callback/'], async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const savedState = oauthStates.get(state);
    oauthStates.delete(state);

    if (!code || !savedState || savedState.provider !== 'spotify' || savedState.expiresAt < Date.now()) {
      res.status(400).send('Spotify OAuth 인증 검증에 실패했습니다.');
      return;
    }

    try {
      const clientId = process.env.SPOTIFY_CLIENT_ID || '';
      const clientSecret = process.env.SPOTIFY_CLIENT_SECRET || '';
      const formParams = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${APP_URL}/api/oauth/spotify/callback`,
      });
      const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      if (clientSecret) {
        const creds = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        headers.Authorization = `Basic ${creds}`;
      } else {
        formParams.set('client_id', clientId);
        if (savedState.codeVerifier) {
          formParams.set('code_verifier', savedState.codeVerifier);
        }
      }

      const tokenResp = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers,
        body: formParams,
      });
      const tokenJson = (await tokenResp.json()) as {access_token?: string};
      if (!tokenResp.ok || !tokenJson.access_token) {
        res.status(400).send('Spotify 액세스 토큰 발급에 실패했습니다.');
        return;
      }

      const session = oauthSessions.get(savedState.sid) || {createdAt: Date.now()};
      session.spotifyToken = tokenJson.access_token;
      oauthSessions.set(savedState.sid, session);

      res.send(`<!doctype html><html><body><script>
        if (window.opener) {
          window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', provider: 'spotify' }, '*');
          window.close();
        } else {
          window.location.href = '/';
        }
      </script><p>Spotify 계정 연동이 완료되었습니다. 이 창을 닫아주세요.</p></body></html>`);
    } catch {
      res.status(500).send('Spotify 연동 처리 중 오류가 발생했습니다.');
    }
  });

  // Export playlist directly to YouTube account
  app.post('/api/export/youtube', verifySameOriginMutation, async (req, res) => {
    const sid = getOrCreateSessionId(req, res);
    const token = oauthSessions.get(sid)?.youtubeToken;
    if (!token) {
      res.status(401).json({error: '먼저 YouTube 계정을 연동해주세요.'});
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.slice(0, 100) : '플리제작소 맞춤 플레이리스트';
    const tracks = Array.isArray(req.body?.tracks)
      ? (req.body.tracks as Array<{title?: string; artist?: string; videoId?: string}>)
      : [];

    try {
      const createResp = await fetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet,status', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          snippet: {
            title: name,
            description: 'Created with 플리제작소',
          },
          status: {privacyStatus: 'private'},
        }),
      });
      const created = (await createResp.json()) as {id?: string; error?: {message?: string}};
      if (!createResp.ok || !created.id) {
        res.status(400).json({error: created.error?.message || 'YouTube 재생목록 생성에 실패했습니다.'});
        return;
      }

      let addedCount = 0;
      for (const t of tracks.slice(0, 25)) {
        let vid = t.videoId;
        if (!vid && t.title) {
          const searchResp = await fetch(
            `https://www.googleapis.com/youtube/v3/search?part=id&type=video&maxResults=1&q=${encodeURIComponent(
              `${t.title} ${t.artist || ''}`,
            )}`,
            {headers: {Authorization: `Bearer ${token}`}},
          );
          if (searchResp.ok) {
            const sData = (await searchResp.json()) as {items?: Array<{id?: {videoId?: string}}>};
            vid = sData.items?.[0]?.id?.videoId;
          }
        }
        if (vid) {
          const addResp = await fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              snippet: {
                playlistId: created.id,
                resourceId: {kind: 'youtube#video', videoId: vid},
              },
            }),
          });
          if (addResp.ok) addedCount++;
        }
      }

      res.json({
        playlistId: created.id,
        url: `https://www.youtube.com/playlist?list=${created.id}`,
        addedCount,
      });
    } catch {
      res.status(500).json({error: 'YouTube API 연동 중 오류가 발생했습니다.'});
    }
  });

  // Export whole playlist directly into the user's Spotify app
  app.post('/api/export/spotify', verifySameOriginMutation, async (req, res) => {
    const sid = getOrCreateSessionId(req, res);
    const token = oauthSessions.get(sid)?.spotifyToken;
    if (!token) {
      res.status(401).json({error: '먼저 Spotify 계정을 연동해주세요.'});
      return;
    }

    const name = typeof req.body?.name === 'string' && req.body.name.trim()
      ? req.body.name.trim().slice(0, 100)
      : '플리제작소 맞춤 플레이리스트';
    const description = typeof req.body?.description === 'string' && req.body.description.trim()
      ? req.body.description.trim().slice(0, 260)
      : '플리제작소에서 생성된 플레이리스트';
    const coverUrl = typeof req.body?.coverUrl === 'string' ? req.body.coverUrl : '';
    const tracks = Array.isArray(req.body?.tracks)
      ? (req.body.tracks as Array<{title?: string; artist?: string; spotifyTrackId?: string}>)
      : [];

    try {
      const meResp = await fetch('https://api.spotify.com/v1/me', {
        headers: {Authorization: `Bearer ${token}`},
      });
      const meJson = (await meResp.json()) as {id?: string};
      if (!meResp.ok || !meJson.id) {
        res.status(401).json({error: 'Spotify 프로필을 확인하지 못했습니다. 다시 로그인해 주세요.'});
        return;
      }

      const plResp = await fetch(`https://api.spotify.com/v1/users/${encodeURIComponent(meJson.id)}/playlists`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name,
          public: false,
          description,
        }),
      });
      const plJson = (await plResp.json()) as {id?: string; external_urls?: {spotify?: string}};
      if (!plResp.ok || !plJson.id) {
        res.status(400).json({error: 'Spotify 플레이리스트 생성에 실패했습니다.'});
        return;
      }

      // Upload custom JPEG cover if provided
      if (coverUrl.startsWith('data:image/jpeg;base64,')) {
        const b64 = coverUrl.slice('data:image/jpeg;base64,'.length);
        if (b64.length > 0 && b64.length < 340_000) {
          await fetch(`https://api.spotify.com/v1/playlists/${encodeURIComponent(plJson.id)}/images`, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'image/jpeg',
            },
            body: b64,
          }).catch(() => undefined);
        }
      }

      const targetTracks = tracks.slice(0, 100);
      const uris: string[] = [];
      const unmatchedTitles: string[] = [];

      const matchSpotifyTrack = async (t: {title?: string; artist?: string; spotifyTrackId?: string}) => {
        if (t.spotifyTrackId) {
          return `spotify:track:${t.spotifyTrackId}`;
        }
        if (!t.title) return null;
        const cleaned = cleanSongMeta(t.title, t.artist || '');
        for (const q of cleaned.queries.slice(0, 2)) {
          const sResp = await fetch(
            `https://api.spotify.com/v1/search?type=track&market=KR&limit=1&q=${encodeURIComponent(q)}`,
            {headers: {Authorization: `Bearer ${token}`}},
          );
          if (sResp.ok) {
            const sJson = (await sResp.json()) as {tracks?: {items?: Array<{uri?: string}>}};
            const uri = sJson.tracks?.items?.[0]?.uri;
            if (uri) return uri;
          }
        }
        return null;
      };

      for (let i = 0; i < targetTracks.length; i += 5) {
        const batch = targetTracks.slice(i, i + 5);
        const results = await Promise.allSettled(batch.map((t) => matchSpotifyTrack(t)));
        results.forEach((resItem, idx) => {
          const uri = resItem.status === 'fulfilled' ? resItem.value : null;
          if (uri) {
            uris.push(uri);
          } else if (batch[idx]?.title) {
            unmatchedTitles.push(batch[idx].title);
          }
        });
      }

      for (let i = 0; i < uris.length; i += 100) {
        const chunk = uris.slice(i, i + 100);
        await fetch(`https://api.spotify.com/v1/playlists/${encodeURIComponent(plJson.id)}/tracks`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({uris: chunk}),
        });
      }

      res.json({
        playlistId: plJson.id,
        url: plJson.external_urls?.spotify || `https://open.spotify.com/playlist/${plJson.id}`,
        appUri: `spotify:playlist:${plJson.id}`,
        addedCount: uris.length,
        totalRequested: targetTracks.length,
        unmatchedTitles,
      });
    } catch {
      res.status(500).json({error: 'Spotify API 연동 중 오류가 발생했습니다.'});
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({error: '요청한 API 경로를 찾을 수 없습니다.'});
  });

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? '파일 크기가 최대 허용 용량(80MB)을 초과했습니다.'
          : '파일 업로드 처리 중 오류가 발생했습니다.';
      res.status(400).json({error: message});
      return;
    }
    if (req.path.startsWith('/api/')) {
      res.status(500).json({error: '서버 요청 처리 중 오류가 발생했습니다.'});
      return;
    }
    next(err);
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: {
          server: httpServer,
        },
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`플리제작소 server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
