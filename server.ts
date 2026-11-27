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
  directStreamUrl?: string;
  publishedText?: string;
  publishedAgeDays?: number;
}

function parsePublishedAgeDays(text?: string): number | null {
  if (!text) return null;
  const s = text.replace(/Streamed|Premiered|최초 공개:/gi, '').trim().toLowerCase();
  if (!s) return null;
  if (/방금|초\s*전|분\s*전|시간\s*전|just now|second|minute|hour/i.test(s)) {
    return 0;
  }
  const dayM = s.match(/(\d+)\s*(?:일|day|days)/i);
  if (dayM) return Number(dayM[1]);
  const weekM = s.match(/(\d+)\s*(?:주|week|weeks)/i);
  if (weekM) return Number(weekM[1]) * 7;
  const monthM = s.match(/(\d+)\s*(?:개월|달|month|months)/i);
  if (monthM) return Number(monthM[1]) * 30;
  const yearM = s.match(/(\d+)\s*(?:년|year|years)/i);
  if (yearM) return Number(yearM[1]) * 365;
  return null;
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
    .replace(/\|.*$/g, ' ')
    .replace(/(?:ft\.?|feat\.?)\s+.*$/gi, ' ')
    .replace(/official|mv|m\/v|lyrics|audio|topic|full|ver\.?|ost|가사|자막/gi, ' ')
    .replace(/[^\w가-힣]+/g, ' ')
    .trim();
}

async function searchYouTubeResults(
  query: string,
  mode: 'youtube' | 'youtube_music' | 'youtube_song' | 'youtube_recent_month' | 'youtube_sort_date',
  timeoutMs = 7000,
): Promise<FederatedSearchItem[]> {
  const spParam =
    mode === 'youtube_music'
      ? '&sp=EgWKAQIQAWoKEAMQBBAJEAoQBQ%3D%3D'
      : mode === 'youtube_song'
        ? '&sp=EgIYAw%3D%3D'
        : mode === 'youtube_recent_month'
          ? '&sp=EgQIBBAB'
          : mode === 'youtube_sort_date'
            ? '&sp=CAISAhAB'
            : '';
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${spParam}`;
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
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

  let data: {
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
                    publishedTimeText?: {simpleText?: string};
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
  try {
    data = JSON.parse(match[1]);
  } catch {
    return [];
  }

  const sections =
    data.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  const items: FederatedSearchItem[] = [];
  const outPlatform =
    mode === 'youtube' || mode === 'youtube_recent_month' || mode === 'youtube_sort_date'
      ? 'youtube'
      : 'youtube_music';
  const maxItems =
    mode === 'youtube_recent_month' || mode === 'youtube_sort_date'
      ? 20
      : mode === 'youtube_song'
        ? 15
        : 8;

  for (const sec of sections) {
    const contents = sec.itemSectionRenderer?.contents || [];
    for (const c of contents) {
      const v = c.videoRenderer;
      if (!v?.videoId) continue;
      const rawTitle = v.title?.runs?.map((r) => r.text || '').join('') || '';
      if (!rawTitle) continue;
      const channel = (v.ownerText?.runs?.[0]?.text || 'YouTube').replace(/ - Topic$/i, '').trim();
      const publishedText = (v.publishedTimeText?.simpleText || '').trim();
      const publishedAgeDays = parsePublishedAgeDays(publishedText);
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
        publishedText: publishedText || undefined,
        publishedAgeDays: publishedAgeDays ?? undefined,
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

  let data: {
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
  try {
    data = JSON.parse(match[1]);
  } catch {
    return [];
  }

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
    .replace(/\b(OFFICIAL\s*CHANNEL|OFFICIAL|CHANNEL|MUSIC)\b/gi, ' ')
    .replace(/^\[[^\]]*\]\s*/g, '')
    .replace(/^[및&\s,]+|[및&\s,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const preprocessedTitle = (rawTitle || '')
    .normalize('NFC')
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\([^)]*(official|mv|m\/v|video|lyrics|가사|자막|번역|해석|ost|part|audio|live|performance|ver\.?|color\s*coded|han|rom|eng|타이틀곡|뮤직비디오)[^)]*\)/gi, ' ')
    .replace(/\b(Official\s*(Music\s*)?Video|Official\s*M\/V|Official\s*Audio|Music\s*Video|M\/V|MV)\b/gi, ' ')
    .replace(/["'“”‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Split by pipe/colon captions (e.g. "롤 아케인 OST | 팀을 승리로 이끌 노래 : Imagine Dragons & JID - Enemy")
  // and pick the segment most likely containing "Artist - Song" or the core song title
  const pipeParts = preprocessedTitle
    .split('|')
    .flatMap((seg) => seg.split(/\s+:\s+|:\s+/))
    .map((s) => s.trim())
    .filter(Boolean);

  let title = preprocessedTitle;
  if (pipeParts.length > 1) {
    const captionPenaltyRe =
      /ost|타이틀곡|공식|뮤직비디오|뮤직|비디오|가사|번역|해석|자막|노래|추천|모음|플레이리스트|이끌|승리|reaction|리액션/i;
    const scoredParts = pipeParts.map((part, idx) => {
      let s = 0;
      if (part.includes(' - ') || part.includes(' _ ')) s += 100;
      if (captionPenaltyRe.test(part)) s -= 45;
      if (/[a-zA-Z]{2,}/.test(part)) s += 10;
      if (part.length >= 3 && part.length <= 65) s += 8;
      if (idx === 0) s += 3;
      return {part, s};
    });
    scoredParts.sort((a, b) => b.s - a.s);
    title = scoredParts[0].part;
  }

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
    } else if (right.length >= left.length || left.length <= 24) {
      // Standard "Artist - Song Title" format (overrides YouTube channel uploader)
      artist = left;
      title = right;
    } else {
      // "Song Title - Artist" format
      title = left;
      artist = right;
    }
  }

  // Strip remaining parenthetical tags & feat/ft clauses for clean search queries
  const bareTitle =
    title
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim() || title;
  const bareArtist =
    artist
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s*(?:&|,|feat\.?|ft\.?|x)\s+.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim() || artist;

  // Extract Latin alias from mixed-script channel/artist name (e.g., "ピノキオピー PINOCCHIOP" -> "PINOCCHIOP")
  const latinArtistTokens = uploaderArtist.match(/[a-zA-Z][a-zA-Z0-9._-]{2,}/g) || [];
  const latinArtist = latinArtistTokens.join(' ').trim();

  const queries: string[] = [];
  if (bareArtist && bareTitle) {
    queries.push(`${bareArtist} ${bareTitle}`);
  }
  if (bareTitle.includes('/')) {
    const slashParts = bareTitle
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    // Prioritize Latin-script slash variants first (e.g. "PINOCCHIOP ENEMy")
    const orderedParts = [...slashParts].sort((a, b) => {
      const aLat = /[a-zA-Z]{2,}/.test(a) ? 1 : 0;
      const bLat = /[a-zA-Z]{2,}/.test(b) ? 1 : 0;
      return bLat - aLat;
    });
    for (const part of orderedParts) {
      if (latinArtist && latinArtist.toLowerCase() !== bareArtist.toLowerCase()) {
        queries.push(`${latinArtist} ${part}`);
      }
      if (bareArtist) queries.push(`${bareArtist} ${part}`);
      queries.push(part);
    }
  }
  if (latinArtist && latinArtist.toLowerCase() !== bareArtist.toLowerCase() && bareTitle) {
    queries.push(`${latinArtist} ${bareTitle}`);
  }
  if (bareTitle) {
    queries.push(bareTitle);
  }
  if (uploaderArtist && uploaderArtist !== bareArtist && bareTitle) {
    queries.push(`${uploaderArtist} ${bareTitle}`);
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
  const transcodings = (track.media?.transcodings || []).filter((tr) => {
    const proto = (tr.format?.protocol || '').toLowerCase();
    const url = (tr.url || '').toLowerCase();
    // Skip DRM-encrypted HLS streams (cbcs / cenc) which ffmpeg cannot decrypt to MP3
    if (proto.includes('encrypted') || url.includes('/cbcs') || url.includes('/cenc')) {
      return false;
    }
    return Boolean(tr.url);
  });
  if (transcodings.length === 0) return null;

  const sorted = [...transcodings].sort((a, b) => {
    const score = (tr: SoundCloudTranscoding) => {
      const preset = (tr.preset || '').toLowerCase();
      const mime = (tr.format?.mime_type || '').toLowerCase();
      let s = 0;
      if (tr.format?.protocol === 'progressive') s += 150;
      if (preset.includes('aac_160') || preset.includes('hq')) s += 95;
      else if (preset.includes('opus')) s += 70;
      else if (preset.includes('mp3')) s += 60;
      else if (preset.includes('aac_256')) s += 55;
      else if (preset.includes('abr_sq')) s += 30;
      else if (preset.includes('aac_96')) s += 20;
      if (mime.includes('mp4a') || mime.includes('opus')) s += 10;
      else if (mime.includes('mpeg') && !mime.includes('mpegurl')) s += 5;
      return s;
    };
    return score(b) - score(a);
  });

  // Resolve top 2 transcoding options in parallel for sub-second speed
  for (let i = 0; i < Math.min(sorted.length, 4); i += 2) {
    const batch = sorted.slice(i, i + 2).filter((tr) => Boolean(tr.url));
    const settled = await Promise.allSettled(
      batch.map(async (tr) => {
        const metaResp = await fetch(`${tr.url}?client_id=${encodeURIComponent(clientId)}`, {
          signal: AbortSignal.timeout(3500),
        });
        if (!metaResp.ok) return null;
        const metaJson = (await metaResp.json()) as {url?: string};
        const resolvedUrl = metaJson.url || '';
        if (!resolvedUrl || /\/(cbcs|cenc)\//i.test(resolvedUrl)) return null;
        return resolvedUrl;
      }),
    );
    for (const item of settled) {
      if (item.status === 'fulfilled' && item.value) {
        return item.value;
      }
    }
  }
  return null;
}

function isFullValidSoundCloudTrack(track: SoundCloudTrackObject, queryRaw: string): boolean {
  if (!track.streamable || track.policy === 'SNIP') return false;
  if (!track.duration || track.duration < 75_000 || track.duration > 660_000) return false;
  if (track.full_duration && track.duration < track.full_duration * 0.85) return false;
  const usableTranscodings = (track.media?.transcodings || []).filter((tr) => {
    const proto = (tr.format?.protocol || '').toLowerCase();
    const url = (tr.url || '').toLowerCase();
    return Boolean(tr.url) && !proto.includes('encrypted') && !url.includes('/cbcs') && !url.includes('/cenc');
  });
  if (usableTranscodings.length === 0) return false;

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
    if (diff <= 3) score += 40;
    else if (diff <= 7) score += 24;
    else if (diff <= 14) score += 8;
    else if (diff > 40) score -= 70;
    else if (diff > 20) score -= 35;
  }

  score += Math.min(14, Math.log10((track.playback_count || 1) + 1) * 2);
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
    )}&client_id=${encodeURIComponent(clientId)}&limit=15`;
    let resp = await fetch(url, {signal: AbortSignal.timeout(3800)});
    if (resp.status === 401 || resp.status === 403) {
      clientId = await getSoundCloudClientId(true);
      resp = await fetch(
        `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(
          q,
        )}&client_id=${encodeURIComponent(clientId)}&limit=15`,
        {signal: AbortSignal.timeout(3800)},
      );
    }
    if (!resp.ok) return [];
    const json = (await resp.json()) as {collection?: SoundCloudTrackObject[]};
    return json.collection || [];
  };

  const seenTrackIds = new Set<number>();
  const validScored: Array<{track: SoundCloudTrackObject; score: number}> = [];
  const ingestBatch = (batch: SoundCloudTrackObject[]) => {
    for (const t of batch) {
      if (t.id && seenTrackIds.has(t.id)) continue;
      if (t.id) seenTrackIds.add(t.id);
      if (!isFullValidSoundCloudTrack(t, `${rawTitle} ${rawArtist}`)) continue;
      const sc = scoreSoundCloudCandidate(t, cleaned.title, cleaned.artist, expectedDurationSec);
      if (sc > 10) {
        validScored.push({track: t, score: sc});
      }
    }
  };

  // Run top 4 queries in parallel so multilingual/caption titles finish in a single round-trip
  const primaryBatches = await Promise.allSettled(
    cleaned.queries.slice(0, 4).map((q) => runQuery(q)),
  );
  for (const resItem of primaryBatches) {
    if (resItem.status === 'fulfilled') ingestBatch(resItem.value);
  }

  validScored.sort((a, b) => b.score - a.score);

  for (const entry of validScored.slice(0, 3)) {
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

  // Start Audius fallback concurrently so fallback incurs zero extra serial wait
  const audiusFallbackPromise = searchAudiusFullTrack(meta.title, meta.artist).catch(() => null);
  const scMatch = await searchSoundCloudFullTrack(
    meta.title,
    meta.artist,
    meta.expectedDurationSec,
  ).catch(() => null);
  if (scMatch) return scMatch;

  return await audiusFallbackPromise;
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

const extractedMp3Cache = new Map<
  string,
  {mp3Buffer: Buffer; durationSec: number; expiresAt: number}
>();

function getCachedExtractedMp3(key: string): {mp3Buffer: Buffer; durationSec: number} | null {
  const hit = extractedMp3Cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    extractedMp3Cache.delete(key);
    return null;
  }
  return {mp3Buffer: hit.mp3Buffer, durationSec: hit.durationSec};
}

function setCachedExtractedMp3(key: string, mp3Buffer: Buffer, durationSec: number): void {
  const now = Date.now();
  for (const [k, v] of extractedMp3Cache.entries()) {
    if (v.expiresAt < now) extractedMp3Cache.delete(k);
  }
  if (extractedMp3Cache.size >= 16) {
    const oldestKey = extractedMp3Cache.keys().next().value;
    if (oldestKey) extractedMp3Cache.delete(oldestKey);
  }
  extractedMp3Cache.set(key, {
    mp3Buffer,
    durationSec,
    expiresAt: now + 10 * 60 * 1000,
  });
}

async function downloadHlsToBuffer(
  playlistUrl: string,
  maxBytes: number,
  validatedHosts: Set<string>,
  depth = 0,
): Promise<{buffer: Buffer; ext: string} | null> {
  if (depth > 2) return null;
  const parsed = await validateExternalUrl(playlistUrl);
  validatedHosts.add(parsed.hostname.toLowerCase());

  const resp = await fetch(playlistUrl, {
    signal: AbortSignal.timeout(3500),
    headers: {'User-Agent': 'SONA-Vault/1.0'},
  });
  if (!resp.ok) return null;
  const text = await resp.text();
  if (!text.includes('#EXTM3U')) return null;

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Follow variant playlist if this is an HLS master playlist
  if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
    const firstVariant = lines.find((l) => !l.startsWith('#'));
    if (!firstVariant) return null;
    const variantUrl = new URL(firstVariant, resp.url || playlistUrl).toString();
    return downloadHlsToBuffer(variantUrl, maxBytes, validatedHosts, depth + 1);
  }

  // Fallback to ffmpeg if stream segments are AES encrypted
  if (lines.some((l) => l.startsWith('#EXT-X-KEY:') && !l.includes('METHOD=NONE'))) {
    return null;
  }

  const baseUrl = resp.url || playlistUrl;
  const initLine = lines.find((l) => l.startsWith('#EXT-X-MAP:'));
  let initUrl: string | null = null;
  if (initLine) {
    const uriMatch = initLine.match(/URI="([^"]+)"/);
    if (uriMatch?.[1]) {
      initUrl = new URL(uriMatch[1], baseUrl).toString();
    }
  }

  const segUrls = lines
    .filter((l) => !l.startsWith('#'))
    .map((l) => new URL(l, baseUrl).toString());
  if (segUrls.length === 0) return null;

  const ensureHostSafe = async (u: string) => {
    const h = new URL(u).hostname.toLowerCase();
    if (!validatedHosts.has(h)) {
      await validateExternalUrl(u);
      validatedHosts.add(h);
    }
  };

  if (initUrl) await ensureHostSafe(initUrl);
  for (const su of segUrls) await ensureHostSafe(su);

  let totalBytes = 0;
  const fetchSeg = async (u: string): Promise<Buffer> => {
    const sr = await fetch(u, {signal: AbortSignal.timeout(10000)});
    if (!sr.ok) throw new Error(`HLS segment failed (${sr.status})`);
    const buf = Buffer.from(await sr.arrayBuffer());
    totalBytes += buf.byteLength;
    if (totalBytes > maxBytes) throw new Error('미디어 크기가 제한을 초과했습니다.');
    return buf;
  };

  const [initBuf, ...segBuffers] = await Promise.all([
    initUrl ? fetchSeg(initUrl) : Promise.resolve(Buffer.alloc(0)),
    ...segUrls.map(fetchSeg),
  ]);
  const ext = initUrl || segUrls[0].includes('.mp4') || segUrls[0].includes('.m4s') ? 'mp4' : 'ts';
  return {buffer: Buffer.concat([initBuf, ...segBuffers]), ext};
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
        '-write_xing',
        '0',
        '-compression_level',
        '9',
        '-threads',
        '0',
        '-ac',
        '2',
        '-id3v2_version',
        '3',
        '-metadata',
        `title=${sanitizeMetadataText(meta.title, 'Untitled Track')}`,
        '-metadata',
        `artist=${sanitizeMetadataText(meta.artist, 'Unknown Artist')}`,
        '-metadata',
        `album=${sanitizeMetadataText(meta.album, 'Music')}`,
        outPath,
      ],
      {timeout: 30000},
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

  // Fast path: download HLS (.m3u8) segments concurrently in Node then encode with fast LAME CBR 320k
  if (/\.m3u8(\?|$)|playlist\.m3u8|hls/i.test(streamUrl)) {
    try {
      const hls = await downloadHlsToBuffer(streamUrl, 65 * 1024 * 1024, new Set<string>());
      if (hls && hls.buffer.byteLength > 20_000) {
        const transcoded = await transcodeBufferToMp3(hls.buffer, hls.ext, meta);
        if (transcoded.mp3Buffer.byteLength >= 100_000) {
          return {
            mp3Buffer: transcoded.mp3Buffer,
            durationSec: transcoded.durationSec >= 10 ? transcoded.durationSec : fallbackDurationSec,
          };
        }
      }
    } catch {
      // fall through to direct stream fallback
    }
  } else {
    // Fast path for progressive streams: download in Node (~0.5s) then transcode locally
    try {
      const {buffer, contentType} = await fetchBufferWithLimit(streamUrl, 65 * 1024 * 1024);
      const isPlaylistManifest =
        contentType.toLowerCase().includes('mpegurl') ||
        buffer.subarray(0, 16).toString('utf8').includes('#EXTM3U');
      if (isPlaylistManifest) {
        const hls = await downloadHlsToBuffer(streamUrl, 65 * 1024 * 1024, new Set<string>());
        if (hls && hls.buffer.byteLength > 20_000) {
          const transcoded = await transcodeBufferToMp3(hls.buffer, hls.ext, meta);
          if (transcoded.mp3Buffer.byteLength >= 100_000) {
            return {
              mp3Buffer: transcoded.mp3Buffer,
              durationSec: transcoded.durationSec >= 10 ? transcoded.durationSec : fallbackDurationSec,
            };
          }
        }
      } else if (buffer.byteLength > 20_000) {
        let ext = 'm4a';
        const ctLower = contentType.toLowerCase();
        if ((ctLower.includes('mpeg') && !ctLower.includes('mpegurl')) || /\.mp3(\?|$)/i.test(streamUrl)) {
          ext = 'mp3';
        } else if (ctLower.includes('mp4') || /\.mp4(\?|$)/i.test(streamUrl)) ext = 'mp4';
        else if (ctLower.includes('webm') || /\.webm(\?|$)/i.test(streamUrl)) ext = 'webm';
        else if (ctLower.includes('ogg')) ext = 'ogg';
        const transcoded = await transcodeBufferToMp3(buffer, ext, meta);
        if (transcoded.mp3Buffer.byteLength >= 100_000) {
          return {
            mp3Buffer: transcoded.mp3Buffer,
            durationSec: transcoded.durationSec >= 10 ? transcoded.durationSec : fallbackDurationSec,
          };
        }
      }
    } catch {
      // fall through to direct ffmpeg HTTP stream
    }
  }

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
        '-write_xing',
        '0',
        '-compression_level',
        '9',
        '-threads',
        '0',
        '-ac',
        '2',
        '-id3v2_version',
        '3',
        '-metadata',
        `title=${sanitizeMetadataText(meta.title, 'Untitled Track')}`,
        '-metadata',
        `artist=${sanitizeMetadataText(meta.artist, 'Unknown Artist')}`,
        '-metadata',
        `album=${sanitizeMetadataText(meta.album, 'Music')}`,
        outPath,
      ],
      {timeout: 18000},
    );
    const mp3Buffer = await fs.readFile(outPath);
    if (mp3Buffer.byteLength < 100_000) {
      throw new Error('변환된 음원 길이가 너무 짧습니다.');
    }
    const rawDur = Math.round((mp3Buffer.byteLength * 8) / 320000);
    const estDuration = rawDur >= 10 ? rawDur : fallbackDurationSec;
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
  const wordTagRe = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;

  // Standard LRC [offset:+/-ms]: positive shifts lyrics earlier, negative shifts later
  let offsetSec = 0;
  const offsetMatch = lrc.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
  if (offsetMatch?.[1]) {
    const offsetMs = Number(offsetMatch[1]);
    if (Number.isFinite(offsetMs)) {
      offsetSec = offsetMs / 1000;
    }
  }

  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(timeTagRe)];
    if (matches.length === 0) continue;
    const text = rawLine.replace(timeTagRe, '').replace(wordTagRe, '').replace(/\s+/g, ' ').trim();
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
      const rawTimeSec = mins * 60 + secs + frac;
      const timeSec = Math.max(0, rawTimeSec - offsetSec);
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

const KOREAN_ARTIST_ALIASES: Record<string, string> = {
  '아이유': 'IU',
  '에픽하이': 'Epik High',
  '뉴진스': 'NewJeans',
  '방탄소년단': 'BTS',
  '블랙핑크': 'BLACKPINK',
  '세븐틴': 'SEVENTEEN',
  '에스파': 'aespa',
  '아이브': 'IVE',
  '르세라핌': 'LE SSERAFIM',
  '데이식스': 'DAY6',
  '태연': 'TAEYEON',
  '지코': 'ZICO',
  '악뮤': 'AKMU',
  '악동뮤지션': 'AKMU',
  '폴킴': 'Paul Kim',
  '헤이즈': 'Heize',
  '성시경': 'Sung Si Kyung',
  '임영웅': 'Lim Young Woong',
  '잔나비': 'JANNABI',
  '크러쉬': 'Crush',
  '백예린': 'Yerin Baek',
  '비비': 'BIBI',
  '볼빨간사춘기': 'BOL4',
  '투모로우바이투게더': 'TOMORROW X TOGETHER',
  '엔하이픈': 'ENHYPEN',
  '스트레이키즈': 'Stray Kids',
  '스트레이 키즈': 'Stray Kids',
  '트와이스': 'TWICE',
  '레드벨벳': 'Red Velvet',
  '엔믹스': 'NMIXX',
  '아일릿': 'ILLIT',
  '키스오브라이프': 'KISS OF LIFE',
  '라이즈': 'RIIZE',
  '투어스': 'TWS',
  '플레이브': 'PLAVE',
  '너드커넥션': 'Nerd Connection',
  '윤하': 'YOUNHA',
  '장범준': 'Jang Beom June',
  '박효신': 'Park Hyo Shin',
  '이무진': 'Lee Mujin',
  '다비치': 'DAVICHI',
  '멜로망스': 'MeloMance',
  '십센치': '10CM',
};

async function fetchLyricsPayload(opts: {
  title: string;
  artist: string;
  manualQuery: string;
  durationSec: number;
}) {
  const cleaned = cleanSongMeta(opts.title || opts.manualQuery, opts.artist);
  const artistLower = cleaned.artist.toLowerCase();
  const aliasArtist =
    KOREAN_ARTIST_ALIASES[cleaned.artist] ||
    Object.entries(KOREAN_ARTIST_ALIASES).find(([ko]) => artistLower.includes(ko))?.[1] ||
    '';

  const queryList: string[] = [];
  if (opts.manualQuery) {
    queryList.push(opts.manualQuery);
  }
  if (aliasArtist && cleaned.title) {
    queryList.push(`${aliasArtist} ${cleaned.title}`);
  }
  for (const q of cleaned.queries) {
    if (!queryList.includes(q)) queryList.push(q);
  }
  if (opts.title && !queryList.includes(opts.title)) {
    queryList.push(opts.title);
  }

  const exactPromise =
    !opts.manualQuery && cleaned.title && (aliasArtist || cleaned.artist)
      ? fetchLrcLibExact(cleaned.title, aliasArtist || cleaned.artist, opts.durationSec)
      : Promise.resolve(null);

  const searchPromises = queryList.slice(0, 3).map((q) => fetchLrcLibSearch(q));
  const [exactMatch, ...searchBatches] = await Promise.all([exactPromise, ...searchPromises]);

  let pool: LrcLibEntry[] = [];
  if (exactMatch) pool.push(exactMatch);
  for (const batch of searchBatches) {
    pool.push(...batch);
  }

  // Fallback extra query if first 3 yielded nothing
  if (pool.length === 0 && queryList[3]) {
    pool.push(...(await fetchLrcLibSearch(queryList[3])));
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
  const targetArtistTokens = Array.from(
    new Set([
      ...normalizeMatchTokens(cleaned.artist).split(' ').filter((w) => w.length >= 2),
      ...normalizeMatchTokens(aliasArtist).split(' ').filter((w) => w.length >= 2),
    ]),
  );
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

      let titleHits = 0;
      for (const tok of targetTitleTokens) {
        if (cTitle.includes(tok)) {
          titleHits++;
          score += 14;
        }
      }
      let artistHits = 0;
      for (const tok of targetArtistTokens) {
        if (cArtist.includes(tok) || cTitle.includes(tok)) {
          artistHits++;
          score += 14;
        }
      }
      // Never let duration proximity pick an unrelated artist (e.g. Eric Clapton over NewJeans)
      if (!opts.manualQuery && targetArtistTokens.length > 0 && artistHits === 0) {
        score -= 90;
      }
      if (!opts.manualQuery && targetTitleTokens.length > 0 && titleHits === 0) {
        score -= 60;
      }

      if (opts.durationSec > 10 && typeof entry.duration === 'number' && entry.duration > 10) {
        const diff = Math.abs(entry.duration - opts.durationSec);
        if (diff <= 2) score += 42;
        else if (diff <= 5) score += 24;
        else if (diff <= 10) score += 10;
        else if (diff > 30) score -= 45;
        else if (diff > 15) score -= 20;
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
      matchedDuration: primary.duration,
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
  // Pre-warm SoundCloud client_id on boot so the first user track extract has zero cold delay
  void getSoundCloudClientId().catch(() => {});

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

      // Verify in parallel batches of 10 with a 5.5s speed budget once >= 5 tracks are ready
      const verifyStartAt = Date.now();
      const verifiedItems: FederatedSearchItem[] = [];
      for (let i = 0; i < candidatePool.length && verifiedItems.length < targetCount; i += 10) {
        if (verifiedItems.length >= Math.min(5, targetCount) && Date.now() - verifyStartAt > 5500) {
          break;
        }
        const batch = candidatePool.slice(i, i + 10);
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
              directStreamUrl: match.streamUrl,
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
        {
          test: /팟캐스트|토크|라디오|스토리|podcast|talk|radio/i,
          yt: ['어쿠스틱 라디오 라이브', '감성 어쿠스틱 인디 노래'],
          deezer: ['acoustic chill', 'indie folk'],
        },
        {
          test: /행복|기분|미소|경쾌|밝|happy|feel\s*good/i,
          yt: ['기분 좋아지는 노래', '밝고 경쾌한 케이팝'],
          deezer: ['happy pop', 'feel good pop'],
        },
        {
          test: /에너지|활력|energy|power|boost/i,
          yt: ['에너지 충전 신나는 팝송', '파워풀한 팝 록 히트곡'],
          deezer: ['upbeat rock pop', 'power pop'],
        },
        {
          test: /출퇴근|통근|commute|아침/i,
          yt: ['출퇴근길 듣기 좋은 노래', '청량한 밴드 노래'],
          deezer: ['city pop', 'korean indie band'],
        },
        {
          test: /로맨스|설레|달달|사랑|연애|romance|love/i,
          yt: ['달달한 사랑 노래', '설레는 로맨스 발라드 인디'],
          deezer: ['romantic ballad', 'sweet love kpop'],
        },
        {
          test: /제이팝|j-?pop|네이팝|일본\s*노래|요아소비|아도|후지이/i,
          yt: ['인기 J-POP 제이팝 명곡', 'YOASOBI Ado Fujii Kaze hits'],
          deezer: ['j-pop hits', 'japanese pop rock'],
        },
        {
          test: /펑크\s*록|펑크록|팝\s*펑크|punk/i,
          yt: ['팝 펑크 록 명곡', 'Green Day Avril Lavigne Paramore hits'],
          deezer: ['pop punk', 'punk rock classics'],
        },
        {
          test: /펑크|그루브|디스코|funk|groove|disco/i,
          yt: ['신나는 펑크 디스코 명곡', 'Earth Wind Fire Jamiroquai Daft Punk'],
          deezer: ['funk disco', 'classic funk groove'],
        },
        {
          test: /(^|\s)팝($|\s|송)|pop\s*hits|빌보드|팝송/i,
          yt: ['인기 빌보드 팝송 베스트', 'Dua Lipa Bruno Mars The Weeknd hits'],
          deezer: ['top pop hits', 'global pop'],
        },
        {
          test: /네오\s*소울|neo\s*soul|소울|soul|r&b/i,
          yt: ['감성 네오 소울 R&B', 'Frank Ocean SZA Daniel Caesar Anderson Paak'],
          deezer: ['neo soul', 'modern r&b'],
        },
        {
          test: /일렉|edm|하우스|테크노|페스티벌|electronic|house/i,
          yt: ['페스티벌 EDM 일렉트로닉 명곡', 'Avicii Zedd Calvin Harris Peggy Gou'],
          deezer: ['electronic dance', 'edm festival'],
        },
        {
          test: /재즈|어쿠스틱|jazz|acoustic/i,
          yt: ['분위기 있는 재즈 어쿠스틱', 'Chet Baker Laufey Norah Jones'],
          deezer: ['vocal jazz', 'acoustic chill'],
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

      // Verify genuine full-length audio streams in parallel batches of 10 (pre-attaching directStreamUrl)
      const verifyStartAt = Date.now();
      const verifiedItems: FederatedSearchItem[] = [];
      for (let i = 0; i < candidatePool.length && verifiedItems.length < targetCount; i += 10) {
        if (verifiedItems.length >= Math.min(5, targetCount) && Date.now() - verifyStartAt > 5500) {
          break;
        }
        const batch = candidatePool.slice(i, i + 10);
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
              directStreamUrl: match.streamUrl,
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

  // Curated Home category track bank (12 categories × 10 genre-accurate songs each)
  interface HomeSongSeed {
    title: string;
    artist: string;
    album: string;
    query?: string;
    preferLive?: boolean;
  }

  const HOME_CATEGORY_BANK: Record<string, HomeSongSeed[]> = {
    all: [
      {title: 'HOME SWEET HOME', artist: 'G-DRAGON (Feat. 태양, 대성)', album: 'HOME SWEET HOME', query: 'G-DRAGON HOME SWEET HOME official audio'},
      {title: 'like JENNIE', artist: 'JENNIE', album: 'Ruby', query: 'JENNIE like JENNIE official audio'},
      {title: 'REBEL HEART', artist: 'IVE', album: 'IVE EMPATHY', query: 'IVE REBEL HEART official audio'},
      {title: 'APT.', artist: '로제 & Bruno Mars', album: 'APT.', query: 'ROSE Bruno Mars APT official audio'},
      {title: 'Whiplash', artist: 'aespa', album: 'Whiplash'},
      {title: 'Die With A Smile', artist: 'Lady Gaga & Bruno Mars', album: 'Die With A Smile'},
      {title: 'HOT', artist: 'LE SSERAFIM', album: 'HOT', query: 'LE SSERAFIM HOT official audio'},
      {title: '오늘만 I LOVE YOU', artist: 'BOYNEXTDOOR', album: '오늘만 I LOVE YOU', query: 'BOYNEXTDOOR 오늘만 I LOVE YOU official audio'},
      {title: 'DRIP', artist: 'BABYMONSTER', album: 'DRIP', query: 'BABYMONSTER DRIP official audio'},
      {title: 'BIRDS OF A FEATHER', artist: 'Billie Eilish', album: 'HIT ME HARD AND SOFT'},
    ],
    podcast: [
      {title: '별 보러 가자', artist: '적재', album: 'FINE', preferLive: true},
      {title: '폰서트', artist: '10CM', album: '4.0'},
      {title: '너의 모든 순간', artist: '성시경', album: '별에서 온 그대 OST'},
      {title: '신호등', artist: '이무진', album: '신호등'},
      {title: '모든 날, 모든 순간', artist: '폴킴', album: '키스 먼저 할까요? OST'},
      {title: '어떻게 이별까지 사랑하겠어, 널 사랑하는 거지', artist: 'AKMU', album: '항해'},
      {title: '주저하는 연인들을 위해', artist: '잔나비', album: '전설'},
      {title: '가을 아침', artist: '아이유', album: '꽃갈피 둘'},
      {title: '취중고백', artist: '김민석', album: '취중고백'},
      {title: '그때 그 아인', artist: '김필', album: '이태원 클라쓰 OST'},
    ],
    happy: [
      {title: '파이팅 해야지', artist: '부석순 (SEVENTEEN)', album: 'SECOND WIND', query: '부석순 파이팅 해야지 audio'},
      {title: '아주 NICE', artist: '세븐틴 (SEVENTEEN)', album: 'Love&Letter Repackage', query: '세븐틴 아주 NICE audio'},
      {title: 'HAPPY', artist: 'DAY6', album: 'Fourever'},
      {title: 'Hype Boy', artist: 'NewJeans', album: 'New Jeans'},
      {title: '첫 만남은 계획대로 되지 않아', artist: 'TWS', album: 'Sparkling Blue'},
      {title: 'Happy', artist: 'Pharrell Williams', album: 'G I R L'},
      {title: 'Dance The Night Away', artist: 'TWICE', album: 'Summer Nights'},
      {title: 'Blueming', artist: '아이유', album: 'Love poem'},
      {title: "CAN'T STOP THE FEELING!", artist: 'Justin Timberlake', album: 'Trolls OST'},
      {title: 'Feel My Rhythm', artist: 'Red Velvet', album: 'The ReVe Festival 2022'},
    ],
    workout: [
      {title: 'ANTIFRAGILE', artist: 'LE SSERAFIM', album: 'ANTIFRAGILE'},
      {title: 'Believer', artist: 'Imagine Dragons', album: 'Evolve'},
      {title: 'Armageddon', artist: 'aespa', album: 'Armageddon'},
      {title: 'Chk Chk Boom', artist: 'Stray Kids', album: 'ATE'},
      {title: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours'},
      {title: 'Pink Venom', artist: 'BLACKPINK', album: 'BORN PINK'},
      {title: 'Lose Yourself', artist: 'Eminem', album: '8 Mile OST'},
      {title: 'BOUNCY (K-HOT CHILLI PEPPERS)', artist: 'ATEEZ', album: 'THE WORLD EP.2'},
      {title: 'Thunder', artist: 'Imagine Dragons', album: 'Evolve'},
      {title: 'Stronger', artist: 'Kanye West', album: 'Graduation'},
    ],
    energy: [
      {title: 'Enemy', artist: 'Imagine Dragons & JID', album: 'Arcane OST', query: 'Imagine Dragons Enemy audio'},
      {title: 'Dynamite', artist: 'BTS', album: 'BE'},
      {title: 'Welcome to the Show', artist: 'DAY6', album: 'Fourever'},
      {title: 'Viva La Vida', artist: 'Coldplay', album: 'Viva La Vida'},
      {title: '해야 (HEYA)', artist: 'IVE', album: 'IVE SWITCH'},
      {title: 'Centuries', artist: 'Fall Out Boy', album: 'American Beauty'},
      {title: 'I AM', artist: 'IVE', album: "I've IVE"},
      {title: 'High Hopes', artist: 'Panic! At The Disco', album: 'Pray for the Wicked'},
      {title: '불타오르네 (FIRE)', artist: 'BTS', album: '화양연화 Young Forever'},
      {title: '뱅뱅뱅 (BANG BANG BANG)', artist: 'BIGBANG', album: 'MADE'},
    ],
    chill: [
      {title: 'Square (2017)', artist: '백예린', album: 'Every letter I sent you.'},
      {title: 'Steal The Show', artist: 'Lauv', album: 'Elemental OST'},
      {title: 'instagram', artist: 'DEAN', album: 'instagram'},
      {title: '비도 오고 그래서', artist: '헤이즈', album: '///'},
      {title: 'Beautiful', artist: 'Crush', album: '도깨비 OST'},
      {title: 'LIMBO', artist: 'keshi', album: 'GABRIEL'},
      {title: '여행', artist: '볼빨간사춘기', album: 'Red Diary Page.2'},
      {title: '양화대교', artist: 'Zion.T', album: '양화대교'},
      {title: 'Sunday Morning', artist: 'Maroon 5', album: 'Songs About Jane'},
      {title: 'TOMBOY', artist: '혁오 (HYUKOH)', album: '23'},
    ],
    commute: [
      {title: '예뻤어', artist: 'DAY6', album: 'Every DAY6 February'},
      {title: '사건의 지평선', artist: '윤하', album: 'END THEORY'},
      {title: '네온 (NEON)', artist: '유키카', album: '서울여자'},
      {title: 'Attention', artist: 'NewJeans', album: 'New Jeans'},
      {title: '옥탑방 (Rooftop)', artist: 'N.Flying', album: 'FLY HIGH PROJECT #2'},
      {title: '뜨거운 여름밤은 가고 남은 건 볼품없지만', artist: '잔나비', album: 'MONKEY HOTEL'},
      {title: '보라빛 밤 (pporappippam)', artist: '선미', album: '보라빛 밤'},
      {title: '2002', artist: 'Anne-Marie', album: 'Speak Your Mind'},
      {title: 'ETA', artist: 'NewJeans', album: 'Get Up'},
      {title: '밤양갱', artist: '비비 (BIBI)', album: '밤양갱'},
    ],
    focus: [
      {title: 'River Flows in You', artist: '이루마', album: 'First Love'},
      {title: 'Summer', artist: 'Joe Hisaishi', album: 'Kikujiro OST'},
      {title: 'Merry Christmas Mr. Lawrence', artist: 'Ryuichi Sakamoto', album: '1996'},
      {title: 'Kiss the Rain', artist: '이루마', album: 'From The Yellow Room'},
      {title: 'Lake Louise', artist: '유키 구라모토', album: 'Lake Misty Blue'},
      {title: "Comptine d'un autre été", artist: 'Yann Tiersen', album: 'Amélie OST'},
      {title: 'Nuvole Bianche', artist: 'Ludovico Einaudi', album: 'Una Mattina'},
      {title: 'Almost Blue', artist: 'Chet Baker', album: "Let's Get Lost"},
      {title: 'Experience', artist: 'Ludovico Einaudi', album: 'In a Time Lapse'},
      {title: '인생의 회전목마', artist: 'Joe Hisaishi', album: '하울의 움직이는 성 OST', query: 'Joe Hisaishi Merry Go Round of Life'},
    ],
    romance: [
      {title: '사랑인가 봐', artist: '멜로망스', album: '사내맞선 OST'},
      {title: '밤편지', artist: '아이유', album: 'Palette'},
      {title: '두 사람', artist: '성시경', album: '다시 꿈꾸고 싶다'},
      {title: 'Perfect', artist: 'Ed Sheeran', album: '÷ (Divide)'},
      {title: '너를 만나', artist: '폴킴', album: '너를 만나'},
      {title: '그대라는 시', artist: '태연', album: '호텔 델루나 OST'},
      {title: '고백', artist: '10CM', album: '두 번째 고백'},
      {title: 'Lover', artist: 'Taylor Swift', album: 'Lover'},
      {title: '마음을 드려요', artist: '아이유', album: '사랑의 불시착 OST'},
      {title: 'Everytime', artist: '첸 & 펀치', album: '태양의 후예 OST'},
    ],
    sleep: [
      {title: '자장가 (Lullaby)', artist: '아이유', album: 'Love poem', query: '아이유 자장가 Lullaby audio'},
      {title: '한숨', artist: '이하이', album: 'SEOULITE'},
      {title: 'Clair de Lune', artist: 'Claude Debussy', album: 'Suite bergamasque'},
      {title: 'Winter Bear', artist: 'V', album: 'Winter Bear', query: 'BTS V Winter Bear audio'},
      {title: '시간과 낙엽', artist: 'AKMU', album: '시간과 낙엽'},
      {title: 'Bye bye my blue', artist: '백예린', album: 'Bye bye my blue'},
      {title: '무릎', artist: '아이유', album: 'CHAT-SHIRE'},
      {title: '감사', artist: '김동률', album: 'Thanks'},
      {title: 'Gymnopédie No. 1', artist: 'Erik Satie', album: 'Trois Gymnopédies'},
      {title: '기억을 걷는 시간', artist: '넬 (NELL)', album: 'Separation Anxiety'},
    ],
    sad: [
      {title: '야생화', artist: '박효신', album: '야생화'},
      {title: '이 바보야', artist: '정승환', album: '목소리'},
      {title: '그때 헤어지면 돼', artist: '로이킴', album: '그때 헤어지면 돼'},
      {title: '어디에도', artist: '엠씨더맥스 (M.C the MAX)', album: 'pathos'},
      {title: 'Someone Like You', artist: 'Adele', album: '21'},
      {title: '소주 한 잔', artist: '임창정', album: 'BYE'},
      {title: '보고싶다', artist: '김범수', album: '3rd. 소원'},
      {title: '총 맞은 것처럼', artist: '백지영', album: 'Sensibility'},
      {title: '눈, 코, 입', artist: '태양', album: 'RISE'},
      {title: '좋니', artist: '윤종신', album: 'LISTEN 010'},
    ],
    party: [
      {title: 'Uptown Funk', artist: 'Mark Ronson & Bruno Mars', album: 'Uptown Special'},
      {title: 'Levitating', artist: 'Dua Lipa', album: 'Future Nostalgia'},
      {title: '강남스타일', artist: 'PSY', album: '싸이6甲 Part.1'},
      {title: 'Get Lucky', artist: 'Daft Punk', album: 'Random Access Memories'},
      {title: 'Summer', artist: 'Calvin Harris', album: 'Motion'},
      {title: 'Next Level', artist: 'aespa', album: 'Next Level'},
      {title: '24K Magic', artist: 'Bruno Mars', album: '24K Magic'},
      {title: 'I Gotta Feeling', artist: 'Black Eyed Peas', album: 'The E.N.D.'},
      {title: 'Firework', artist: 'Katy Perry', album: 'Teenage Dream'},
      {title: '뚜두뚜두 (DDU-DU DDU-DU)', artist: 'BLACKPINK', album: 'SQUARE UP'},
    ],
    genre_pop: [
      {title: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours'},
      {title: 'Cruel Summer', artist: 'Taylor Swift', album: 'Lover'},
      {title: "Don't Start Now", artist: 'Dua Lipa', album: 'Future Nostalgia'},
      {title: 'Locked out of Heaven', artist: 'Bruno Mars', album: 'Unorthodox Jukebox'},
      {title: 'As It Was', artist: 'Harry Styles', album: "Harry's House"},
      {title: 'STAY', artist: 'The Kid LAROI & Justin Bieber', album: 'F*CK LOVE 3'},
      {title: 'Attention', artist: 'Charlie Puth', album: 'Voicenotes'},
      {title: 'Shape of You', artist: 'Ed Sheeran', album: '÷ (Divide)'},
      {title: '7 rings', artist: 'Ariana Grande', album: 'thank u, next'},
      {title: 'vampire', artist: 'Olivia Rodrigo', album: 'GUTS'},
    ],
    genre_jpop: [
      {title: 'Idol (アイドル)', artist: 'YOASOBI', album: 'THE BOOK 3', query: 'YOASOBI Idol アイドル official'},
      {title: 'KICK BACK', artist: 'Kenshi Yonezu', album: 'LOST CORNER', query: 'Kenshi Yonezu KICK BACK official'},
      {title: 'Show (唱)', artist: 'Ado', album: 'Zanmu', query: 'Ado 唱 Show official'},
      {title: 'Shinunoga E-Wa (死ぬのがいいわ)', artist: 'Fujii Kaze', album: 'HELP EVER HURT NEVER', query: 'Fujii Kaze Shinunoga E-Wa audio'},
      {title: 'Kaiju no Hanauta (怪獣の花唄)', artist: 'Vaundy', album: 'strobo', query: 'Vaundy 怪獣の花唄 official'},
      {title: 'Pretender', artist: 'Official HIGE DANdism', album: 'Traveler'},
      {title: 'Bling-Bang-Bang-Born', artist: 'Creepy Nuts', album: 'Bling-Bang-Bang-Born'},
      {title: 'NIGHT DANCER', artist: 'imase', album: 'BONKAI'},
      {title: 'Lilac (ライラック)', artist: 'Mrs. GREEN APPLE', album: 'Lilac', query: 'Mrs GREEN APPLE ライラック Lilac official'},
      {title: 'Dry Flower (ドライフラワー)', artist: 'Yuuri', album: '壱 (Ichi)', query: '優里 ドライフラワー Yuuri official'},
    ],
    genre_vocaloid: [
      {title: 'Mesmerizer (メズマライザー)', artist: '32ki (feat. 初音ミク · 重音テト)', album: 'Mesmerizer', query: '32ki Mesmerizer メズマライザー 初音ミク'},
      {title: 'Monitoring (モニタリング)', artist: 'DECO*27 (feat. 初音ミク)', album: 'Monitoring', query: 'DECO*27 Monitoring モニタリング 初音ミク official'},
      {title: 'Rabbit Hole (ラビットホール)', artist: 'DECO*27 (feat. 初音ミク)', album: 'Rabbit Hole', query: 'DECO*27 ラビットホール Rabbit Hole official'},
      {title: 'KING', artist: 'Kanaria (feat. GUMI)', album: 'KING', query: 'Kanaria KING Vocaloid official'},
      {title: 'Senbonzakura (千本桜)', artist: '黒うさP (feat. 初音ミク)', album: '千本桜', query: '千本桜 Senbonzakura 初音ミク official'},
      {title: 'Tell Your World', artist: 'livetune (feat. 初音ミク)', album: 'Re:Dial', query: 'livetune Tell Your World Hatsune Miku'},
      {title: 'God-ish (神っぽいな)', artist: 'PinocchioP (feat. 初音ミク)', album: 'META', query: 'PinocchioP 神っぽいな God-ish official'},
      {title: 'Aishite Aishite Aishite (愛して愛して愛して)', artist: 'Kikuo (feat. 初音ミク)', album: 'きくおミク3', query: 'Kikuo 愛して愛して愛して Aishite'},
      {title: 'Charles (シャルル)', artist: 'バルーン (Balloon)', album: 'corridor', query: 'バルーン シャルル Charles Vocaloid'},
      {title: 'Unknown Mother-Goose (アンノウン・マザーグース)', artist: 'wowaka (feat. 初音ミク)', album: 'アンノウン・マザーグース', query: 'wowaka アンノウン・マザーグース Unknown Mother-Goose'},
    ],
    genre_punk: [
      {title: 'American Idiot', artist: 'Green Day', album: 'American Idiot'},
      {title: 'All the Small Things', artist: 'blink-182', album: 'Enema of the State'},
      {title: 'Sk8er Boi', artist: 'Avril Lavigne', album: 'Let Go'},
      {title: 'Welcome to the Black Parade', artist: 'My Chemical Romance', album: 'The Black Parade'},
      {title: 'Misery Business', artist: 'Paramore', album: 'RIOT!'},
      {title: 'In Too Deep', artist: 'Sum 41', album: 'All Killer No Filler'},
      {title: "The Kids Aren't Alright", artist: 'The Offspring', album: 'Americana'},
      {title: "Sugar, We're Goin Down", artist: 'Fall Out Boy', album: 'From Under the Cork Tree'},
      {title: 'The Beginning', artist: 'ONE OK ROCK', album: '人生×僕='},
      {title: 'Smells Like Teen Spirit', artist: 'Nirvana', album: 'Nevermind'},
    ],
    genre_funk: [
      {title: 'September', artist: 'Earth, Wind & Fire', album: 'The Best of Earth, Wind & Fire'},
      {title: 'Superstition', artist: 'Stevie Wonder', album: 'Talking Book'},
      {title: 'Virtual Insanity', artist: 'Jamiroquai', album: 'Travelling Without Moving'},
      {title: 'Get Lucky', artist: 'Daft Punk & Pharrell Williams', album: 'Random Access Memories'},
      {title: 'Treasure', artist: 'Bruno Mars', album: 'Unorthodox Jukebox'},
      {title: 'Le Freak', artist: 'CHIC', album: "C'est Chic"},
      {title: "Don't Stop 'Til You Get Enough", artist: 'Michael Jackson', album: 'Off the Wall'},
      {title: 'Leave The Door Open', artist: 'Silk Sonic', album: 'An Evening with Silk Sonic'},
      {title: 'Tieduprightnow', artist: 'Parcels', album: 'Parcels'},
      {title: 'Celebration', artist: 'Kool & The Gang', album: 'Celebrate!'},
    ],
    genre_kpop: [
      {title: 'Super Shy', artist: 'NewJeans', album: 'Get Up'},
      {title: 'Supernova', artist: 'aespa', album: 'Armageddon'},
      {title: 'LOVE DIVE', artist: 'IVE', album: 'LOVE DIVE'},
      {title: 'Dynamite', artist: 'BTS', album: 'BE'},
      {title: '손오공 (Super)', artist: '세븐틴 (SEVENTEEN)', album: 'FML'},
      {title: 'Pink Venom', artist: 'BLACKPINK', album: 'BORN PINK'},
      {title: 'ANTIFRAGILE', artist: 'LE SSERAFIM', album: 'ANTIFRAGILE'},
      {title: '예뻤어 (You Were Beautiful)', artist: 'DAY6', album: 'SUNRISE'},
      {title: 'Love wins all', artist: '아이유', album: 'The Winning'},
      {title: '특 (S-Class)', artist: 'Stray Kids', album: '★★★★★ (5-STAR)'},
    ],
    genre_hiphop: [
      {title: 'Not Like Us', artist: 'Kendrick Lamar', album: 'Not Like Us'},
      {title: 'SICKO MODE', artist: 'Travis Scott', album: 'ASTROWORLD'},
      {title: "God's Plan", artist: 'Drake', album: 'Scorpion'},
      {title: '몸매 (MOMMAE)', artist: '박재범 (Jay Park)', album: 'WORLDWIDE'},
      {title: '아무노래', artist: '지코 (ZICO)', album: '아무노래'},
      {title: 'Martini Blue', artist: 'DPR LIVE', album: 'Her'},
      {title: 'Nerdy Love', artist: 'pH-1 (Feat. 백예린)', album: 'Nerdy Love'},
      {title: 'Lose Yourself', artist: 'Eminem', album: '8 Mile'},
      {title: 'Sunflower', artist: 'Post Malone & Swae Lee', album: 'Spider-Man: Into the Spider-Verse'},
      {title: 'METEOR', artist: '창모 (CHANGMO)', album: 'Boyhood'},
    ],
    genre_rnb: [
      {title: 'Pink + White', artist: 'Frank Ocean', album: 'Blonde'},
      {title: 'Kill Bill', artist: 'SZA', album: 'SOS'},
      {title: 'Best Part', artist: 'Daniel Caesar & H.E.R.', album: 'Freudian'},
      {title: 'Come Down', artist: 'Anderson .Paak', album: 'Malibu'},
      {title: 'D (Half Moon)', artist: 'DEAN', album: '130 mood : TRBL'},
      {title: 'SOFA', artist: '크러쉬 (Crush)', album: 'SOFA'},
      {title: 'Square (2017)', artist: '백예린', album: 'Every letter I sent you.'},
      {title: '와르르 ♥', artist: 'Colde (콜드)', album: 'Love Part 1'},
      {title: 'Them Changes', artist: 'Thundercat', album: 'Drunk'},
      {title: 'Focus', artist: 'H.E.R.', album: 'H.E.R.'},
    ],
    genre_citypop: [
      {title: 'Plastic Love', artist: 'Mariya Takeuchi', album: 'VARIETY', query: 'Mariya Takeuchi Plastic Love'},
      {title: 'Stay With Me (真夜中のドア)', artist: 'Miki Matsubara', album: 'Pocket Park', query: 'Miki Matsubara Stay With Me'},
      {title: 'Ride On Time', artist: 'Tatsuro Yamashita', album: 'RIDE ON TIME'},
      {title: 'Remember Summer Days', artist: 'Anri', album: 'TIMELY!!'},
      {title: '네온 (NEON)', artist: '유키카 (YUKIKA)', album: '서울여자'},
      {title: 'Popo (How deep is our love?)', artist: '백예린', album: 'Every letter I sent you.'},
      {title: 'Telephone Number', artist: 'Junko Ohashi', album: 'Magical'},
      {title: '드라이브', artist: '김현철', album: '1집'},
      {title: 'With The Star', artist: 'Bronze', album: 'East Shore'},
      {title: '1호선', artist: '레인보우 노트 (Rainbow Note)', album: '1호선'},
    ],
    genre_edm: [
      {title: 'Wake Me Up', artist: 'Avicii', album: 'True'},
      {title: 'Clarity', artist: 'Zedd & Foxes', album: 'Clarity'},
      {title: 'Summer', artist: 'Calvin Harris', album: 'Motion'},
      {title: 'Animals', artist: 'Martin Garrix', album: 'Animals'},
      {title: 'Titanium', artist: 'David Guetta & Sia', album: 'Nothing but the Beat'},
      {title: 'Closer', artist: 'The Chainsmokers & Halsey', album: 'Collage'},
      {title: 'Faded', artist: 'Alan Walker', album: 'Different World'},
      {title: 'Happier', artist: 'Marshmello & Bastille', album: 'Happier'},
      {title: 'Delilah (pull me out of this)', artist: 'Fred again..', album: 'Actual Life 3'},
      {title: '(It Goes Like) Nanana', artist: 'Peggy Gou', album: 'I Hear You'},
    ],
    genre_jazz: [
      {title: 'Almost Blue', artist: 'Chet Baker', album: 'Let’s Get Lost'},
      {title: 'Fly Me to the Moon', artist: 'Frank Sinatra', album: 'It Might as Well Be Swing'},
      {title: "Don't Know Why", artist: 'Norah Jones', album: 'Come Away with Me'},
      {title: 'From The Start', artist: 'Laufey', album: 'Bewitched'},
      {title: 'Waltz for Debby', artist: 'Bill Evans Trio', album: 'Waltz for Debby'},
      {title: 'Blue in Green', artist: 'Miles Davis', album: 'Kind of Blue'},
      {title: 'Slow Dancing in a Burning Room', artist: 'John Mayer', album: 'Continuum'},
      {title: 'Put Your Records On', artist: 'Corinne Bailey Rae', album: 'Corinne Bailey Rae'},
      {title: 'Make Up', artist: '샘김 (Sam Kim)', album: 'Sun And Moon'},
      {title: '별 보러 가자', artist: '적재', album: 'FINE'},
    ],
  };

  const HOME_MOOD_ORDER = [
    'latest',
    'podcast',
    'happy',
    'workout',
    'energy',
    'chill',
    'commute',
    'focus',
    'romance',
    'sleep',
    'sad',
    'party',
  ];

  const HOME_GENRE_ORDER = [
    'genre_pop',
    'genre_jpop',
    'genre_vocaloid',
    'genre_punk',
    'genre_funk',
    'genre_kpop',
    'genre_hiphop',
    'genre_rnb',
    'genre_citypop',
    'genre_edm',
    'genre_jazz',
  ];

  const HOME_COMBO_BANK: Record<string, HomeSongSeed[]> = {
    happy__genre_vocaloid: [
      {title: 'Tell Your World', artist: 'livetune (feat. 初音ミク)', album: 'Re:Dial', query: 'livetune Tell Your World Hatsune Miku'},
      {title: 'Happy Synthesizer (ハッピーシンセサイザ)', artist: 'EasyPop (feat. 巡音ルカ · GUMI)', album: 'Happy Synthesizer', query: 'EasyPop ハッピーシンセサイザ Vocaloid'},
      {title: 'Sweet Magic (スイートマジック)', artist: 'Junky (feat. 鏡音リン)', album: 'Sweet Magic', query: 'Junky スイートマジック Sweet Magic'},
      {title: 'M@GICAL☆CURE! LOVE ♥ SHOT!', artist: 'SAWTOWNE (feat. Hatsune Miku)', album: 'MIKU EXPO', query: 'SAWTOWNE MAGICAL CURE LOVE SHOT Hatsune Miku'},
      {title: 'Positive Dance Time (ポジティブ☆ダンスタイム)', artist: 'Kinoshita (feat. 音街ウナ · 鏡音リン)', album: 'Positive Dance Time', query: 'キノシタ ポジティブ ダンスタイム'},
      {title: '39 Music! (39みゅーじっく!)', artist: 'MikitoP (feat. 初音ミク)', album: 'Magical Mirai 2016', query: 'みきとP 39みゅーじっく 初音ミク'},
      {title: 'AgeAge Again (アゲアゲアゲイン)', artist: 'Mitchie M (feat. 初音ミク)', album: 'グレイテスト・アイドル', query: 'Mitchie M アゲアゲアゲイン 初音ミク'},
      {title: 'Drop Pop Candy', artist: 'Giga & Reol (feat. 鏡音リン · 巡音ルカ)', album: 'Drop Pop Candy', query: 'Giga Reol Drop Pop Candy Vocaloid'},
      {title: 'Vampire (ヴァンパイア)', artist: 'DECO*27 (feat. 初音ミク)', album: 'MANNEQUIN', query: 'DECO*27 ヴァンパイア Vampire 初音ミク'},
      {title: 'Gunjou Sanka (群青讃歌)', artist: 'Eve (feat. 初音ミク)', album: 'Project SEKAI', query: 'Eve 群青讃歌 初音ミク'},
    ],
    sad__genre_vocaloid: [
      {title: 'Charles (シャルル)', artist: 'バルーン (Balloon)', album: 'corridor', query: 'バルーン シャルル Charles Vocaloid'},
      {title: 'Rolling Girl (ローリンガール)', artist: 'wowaka (feat. 初音ミク)', album: 'UNHAPPY REFRAIN', query: 'wowaka ローリンガール Rolling Girl'},
      {title: 'Deep Sea Girl (深海少女)', artist: 'Yuuyu (feat. 初音ミク)', album: '深海少女', query: 'ゆうゆ 深海少女 Deep Sea Girl 初音ミク'},
      {title: 'Lagtrain (ラグトレイン)', artist: 'inabakumori (feat. 歌愛ユキ)', album: 'Anticyclone', query: '稲葉曇 ラグトレイン Lagtrain'},
      {title: 'Kyukurarin (きゅうくらりん)', artist: 'iyowa (feat. 可不)', album: 'わたしのヘリテージ', query: 'いよわ きゅうくらりん Kyukurarin'},
      {title: 'Calc.', artist: 'JimmyThumb-P (feat. 初音ミク)', album: 'Reboot', query: 'ジミーサムP Calc 初音ミク'},
      {title: 'From Y to Y', artist: 'JimmyThumb-P (feat. 初音ミク)', album: 'Toy Box', query: 'ジミーサムP From Y to Y 初音ミク'},
      {title: 'Meltdown (炉心融解)', artist: 'iroha(sasaki) (feat. 鏡音リン)', album: '炉心融解', query: 'iroha 炉心融解 Meltdown 鏡音リン'},
      {title: 'Shoujo Rei (少女レイ)', artist: 'MikitoP (feat. 初音ミク)', album: 'DAISAN', query: 'みきとP 少女レイ Shoujo Rei'},
      {title: 'Kokoro (ココロ)', artist: 'Toraboruta (feat. 鏡音リン)', album: 'ココロ', query: 'トラボルタ ココロ 鏡音リン'},
    ],
    workout__genre_vocaloid: [
      {title: 'Ghost Rule (ゴーストルール)', artist: 'DECO*27 (feat. 初音ミク)', album: 'GHOST', query: 'DECO*27 ゴーストルール Ghost Rule'},
      {title: 'Hibana (ヒバナ)', artist: 'DECO*27 (feat. 初音ミク)', album: 'アンドロイドガール', query: 'DECO*27 ヒバナ Hibana 初音ミク'},
      {title: 'BRING IT ON (劣等上等)', artist: 'Giga (feat. 鏡音リン・レン)', album: '劣等上等', query: 'Giga 劣等上等 BRING IT ON Vocaloid'},
      {title: 'Roki (ロキ)', artist: 'MikitoP (feat. 鏡音リン)', album: 'ロキ', query: 'みきとP ロキ Roki Vocaloid'},
      {title: 'Senbonzakura (千本桜)', artist: '黒うさP (feat. 初音ミク)', album: '千本桜', query: '千本桜 Senbonzakura 初音ミク official'},
      {title: 'Teo (テオ)', artist: 'Omoi (feat. 初音ミク)', album: 'ファーストワルツ', query: 'Omoi テオ Teo 初音ミク'},
      {title: 'KING', artist: 'Kanaria (feat. GUMI)', album: 'KING', query: 'Kanaria KING Vocaloid official'},
      {title: 'Identity (アイデンティティ)', artist: 'Kanaria (feat. 初音ミク · GUMI)', album: 'Identity', query: 'Kanaria アイデンティティ Identity'},
      {title: 'Alien Alien (エイリアンエイリアン)', artist: 'Nayutalien (feat. 初音ミク)', album: 'ナユタン星からの物体Y', query: 'ナユタン星人 エイリアンエイリアン 初音ミク'},
      {title: 'World Is Mine (ワールドイズマイン)', artist: 'supercell (feat. 初音ミク)', album: 'supercell', query: 'supercell World is Mine Hatsune Miku'},
    ],
    happy__genre_jpop: [
      {title: 'ダンスホール (Dance Hall)', artist: 'Mrs. GREEN APPLE', album: 'ANTENNA', query: 'Mrs GREEN APPLE ダンスホール official'},
      {title: 'きらり (Kirari)', artist: 'Fujii Kaze', album: 'LOVE ALL SERVE ALL', query: 'Fujii Kaze Kirari きらり official'},
      {title: 'ミックスナッツ (Mixed Nuts)', artist: 'Official HIGE DANdism', album: 'Editorial', query: 'Official HIGE DANdism Mixed Nuts official'},
      {title: '祝福 (The Blessing)', artist: 'YOASOBI', album: 'THE BOOK 3', query: 'YOASOBI 祝福 official'},
      {title: 'Habit', artist: 'SEKAI NO OWARI', album: 'Nautilus'},
      {title: 'POP SONG', artist: 'Kenshi Yonezu', album: 'LOST CORNER'},
      {title: 'CHE.R.RY', artist: 'YUI', album: 'CAN’T BUY MY LOVE'},
      {title: 'ライラック (Lilac)', artist: 'Mrs. GREEN APPLE', album: 'Lilac', query: 'Mrs GREEN APPLE ライラック official'},
      {title: 'NIGHT DANCER', artist: 'imase', album: 'BONKAI'},
      {title: '恋 (Koi)', artist: 'Gen Hoshino (星野源)', album: 'POP VIRUS', query: '星野源 恋 Gen Hoshino official'},
    ],
    sad__genre_jpop: [
      {title: 'Lemon', artist: 'Kenshi Yonezu', album: 'STRAY SHEEP'},
      {title: 'ドライフラワー (Dry Flower)', artist: 'Yuuri', album: '壱 (Ichi)', query: '優里 ドライフラワー official'},
      {title: 'First Love', artist: 'Hikaru Utada', album: 'First Love'},
      {title: 'カタオモイ (Kataomoi)', artist: 'Aimer', album: 'daydream', query: 'Aimer カタオモイ official'},
      {title: 'Pretender', artist: 'Official HIGE DANdism', album: 'Traveler'},
      {title: '満ちてゆく (Michi Teyu Ku)', artist: 'Fujii Kaze', album: '満ちてゆく', query: 'Fujii Kaze 満ちてゆく official'},
      {title: 'ベテルギウス (Betelgeuse)', artist: 'Yuuri', album: '壱 (Ichi)', query: '優里 ベテルギウス official'},
      {title: 'なんでもないや (Nandemonaiya)', artist: 'RADWIMPS', album: 'Your Name.'},
      {title: 'マリーゴールド (Marigold)', artist: 'Aimyon', album: '瞬間的シックスセンス'},
      {title: '水平線 (Suiheisen)', artist: 'back number', album: 'ユーモア', query: 'back number 水平線 official'},
    ],
    workout__genre_jpop: [
      {title: 'KICK BACK', artist: 'Kenshi Yonezu', album: 'LOST CORNER'},
      {title: '紅蓮華 (Gurenge)', artist: 'LiSA', album: 'LEO-NiNE', query: 'LiSA 紅蓮華 Gurenge official'},
      {title: '唱 (Show)', artist: 'Ado', album: 'Zanmu', query: 'Ado 唱 Show official'},
      {title: 'Bling-Bang-Bang-Born', artist: 'Creepy Nuts', album: 'Bling-Bang-Bang-Born'},
      {title: 'アイドル (Idol)', artist: 'YOASOBI', album: 'THE BOOK 3', query: 'YOASOBI Idol アイドル official'},
      {title: '新時代 (New Genesis)', artist: 'Ado', album: 'ウタの歌', query: 'Ado 新時代 New Genesis official'},
      {title: '廻廻奇譚 (Kaikai Kitan)', artist: 'Eve', album: '廻人', query: 'Eve 廻廻奇譚 official'},
      {title: 'シルエット (Silhouette)', artist: 'KANA-BOON', album: 'TIME'},
      {title: 'インフェルノ (Inferno)', artist: 'Mrs. GREEN APPLE', album: 'Attitude', query: 'Mrs GREEN APPLE インフェルノ official'},
      {title: 'ピースサイン (Peace Sign)', artist: 'Kenshi Yonezu', album: 'BOOTLEG'},
    ],
    chill__genre_jpop: [
      {title: '死ぬのがいいわ (Shinunoga E-Wa)', artist: 'Fujii Kaze', album: 'HELP EVER HURT NEVER'},
      {title: '怪獣の花唄', artist: 'Vaundy', album: 'strobo'},
      {title: '踊り子 (Odoriko)', artist: 'Vaundy', album: 'replica', query: 'Vaundy 踊り子 official'},
      {title: 'ガーデン (Garden)', artist: 'Fujii Kaze', album: 'LOVE ALL SERVE ALL'},
      {title: 'なんでもないよ、(Nandemonaiyo)', artist: 'Macaroni Empitsu', album: 'ハッピーエンドへの期待は'},
      {title: 'ハルノヒ (Harunohi)', artist: 'Aimyon', album: 'おいしいパスタがあると聞いて'},
      {title: '点描の唄 (Tenbyou no Uta)', artist: 'Mrs. GREEN APPLE', album: '青と夏'},
      {title: '白日 (Hakujitsu)', artist: 'King Gnu', album: 'CEREMONY'},
      {title: 'W / X / Y', artist: 'Tani Yuuki', album: 'Memories'},
      {title: '打上花火 (Uchiage Hanabi)', artist: 'DAOKO × Kenshi Yonezu', album: 'THANK YOU BLUE'},
    ],
    sleep__genre_jpop: [
      {title: '満ちてゆく (Michi Teyu Ku)', artist: 'Fujii Kaze', album: '満ちてゆく'},
      {title: '115万キロのフィルム', artist: 'Official HIGE DANdism', album: 'エスカパレード'},
      {title: 'クリスマスソング', artist: 'back number', album: 'シャンデリア'},
      {title: 'ひまわりの約束', artist: 'Motohiro Hata', album: '青の光景'},
      {title: '奏 (Kanade)', artist: 'Sukima Switch', album: '夏雲ノイズ'},
      {title: 'やさしさで溢れるように', artist: 'JUJU', album: 'What’s Love?'},
      {title: 'Lemon', artist: 'Kenshi Yonezu', album: 'STRAY SHEEP'},
      {title: 'One Last Kiss', artist: 'Hikaru Utada', album: 'BADモード'},
      {title: 'さくら (Sakura)', artist: 'Naotaro Moriyama', album: '新たな世界へ'},
      {title: '366日', artist: 'HY', album: 'HeartY'},
    ],
    romance__genre_jpop: [
      {title: 'I LOVE...', artist: 'Official HIGE DANdism', album: 'Editorial'},
      {title: 'Subtitle', artist: 'Official HIGE DANdism', album: 'Rejoice'},
      {title: 'First Love', artist: 'Hikaru Utada', album: 'First Love'},
      {title: '高嶺の花子さん', artist: 'back number', album: 'ラブストーリー'},
      {title: 'マリーゴールド', artist: 'Aimyon', album: '瞬間的シックスセンス'},
      {title: '愛を伝えたいだとか', artist: 'Aimyon', album: '青春のエキサイトメント'},
      {title: '花束のかわりにメロディーを', artist: 'Shota Shimizu', album: 'PROUD'},
      {title: '点描の唄', artist: 'Mrs. GREEN APPLE & 井上苑子', album: '青と夏'},
      {title: 'チェリー', artist: 'Spitz', album: 'インディゴ地平線'},
      {title: '恋 (Koi)', artist: 'Gen Hoshino', album: 'POP VIRUS'},
    ],
    happy__genre_pop: [
      {title: 'Happy', artist: 'Pharrell Williams', album: 'G I R L'},
      {title: "Can't Stop the Feeling!", artist: 'Justin Timberlake', album: 'Trolls'},
      {title: 'Levitating', artist: 'Dua Lipa', album: 'Future Nostalgia'},
      {title: 'Uptown Funk', artist: 'Mark Ronson & Bruno Mars', album: 'Uptown Special'},
      {title: 'Shake It Off', artist: 'Taylor Swift', album: '1989'},
      {title: 'Walking On Sunshine', artist: 'Katrina & The Waves', album: 'Katrina & The Waves'},
      {title: 'Sunroof', artist: 'Nicky Youre & dazy', album: 'Good Times Go'},
      {title: 'Treasure', artist: 'Bruno Mars', album: 'Unorthodox Jukebox'},
      {title: 'Firework', artist: 'Katy Perry', album: 'Teenage Dream'},
      {title: 'Sunday Best', artist: 'Surfaces', album: 'Where the Light Is'},
    ],
    sad__genre_pop: [
      {title: 'Someone Like You', artist: 'Adele', album: '21'},
      {title: 'Someone You Loved', artist: 'Lewis Capaldi', album: 'Divinely Uninspired to a Hellish Extent'},
      {title: "when the party's over", artist: 'Billie Eilish', album: 'WHEN WE ALL FALL ASLEEP'},
      {title: 'Stay With Me', artist: 'Sam Smith', album: 'In the Lonely Hour'},
      {title: 'Fix You', artist: 'Coldplay', album: 'X&Y'},
      {title: 'All I Want', artist: 'Kodaline', album: 'In a Perfect World'},
      {title: 'drivers license', artist: 'Olivia Rodrigo', album: 'SOUR'},
      {title: 'Easy On Me', artist: 'Adele', album: '30'},
      {title: 'Glimpse of Us', artist: 'Joji', album: 'SMITHEREENS'},
      {title: '7 Years', artist: 'Lukas Graham', album: 'Lukas Graham'},
    ],
    workout__genre_pop: [
      {title: 'Physical', artist: 'Dua Lipa', album: 'Future Nostalgia'},
      {title: 'Believer', artist: 'Imagine Dragons', album: 'Evolve'},
      {title: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours'},
      {title: 'Stronger (What Doesn’t Kill You)', artist: 'Kelly Clarkson', album: 'Stronger'},
      {title: 'Roar', artist: 'Katy Perry', album: 'PRISM'},
      {title: 'Thunder', artist: 'Imagine Dragons', album: 'Evolve'},
      {title: 'Titanium', artist: 'David Guetta & Sia', album: 'Nothing but the Beat'},
      {title: 'Runaway (U & I)', artist: 'Galantis', album: 'Pharmacy'},
      {title: 'Dance Monkey', artist: 'Tones And I', album: 'The Kids Are Coming'},
      {title: 'Cruel Summer', artist: 'Taylor Swift', album: 'Lover'},
    ],
    happy__genre_kpop: [
      {title: '파이팅 해야지 (Fighting)', artist: '부석순 (SEVENTEEN)', album: 'SECOND WIND'},
      {title: 'VERY NICE (아주 NICE)', artist: '세븐틴 (SEVENTEEN)', album: 'Love & Letter'},
      {title: 'Super Shy', artist: 'NewJeans', album: 'Get Up'},
      {title: 'Dynamite', artist: 'BTS', album: 'BE'},
      {title: 'After LIKE', artist: 'IVE', album: 'After LIKE'},
      {title: 'ASAP', artist: 'STAYC', album: 'STAYDOM'},
      {title: 'What is Love?', artist: 'TWICE', album: 'What is Love?'},
      {title: 'HAPPY', artist: 'DAY6', album: 'Fourever'},
      {title: 'Dolphin', artist: '오마이걸 (OH MY GIRL)', album: 'NONSTOP'},
      {title: '고민중독 (T.B.H)', artist: 'QWER', album: 'MANITO'},
    ],
    sad__genre_kpop: [
      {title: 'Love wins all', artist: '아이유', album: 'The Winning'},
      {title: '밤편지 (Through the Night)', artist: '아이유', album: 'Palette'},
      {title: '어떻게 이별까지 사랑하겠어, 널 사랑하는 거지', artist: 'AKMU', album: '항해'},
      {title: '눈, 코, 입 (Eyes, Nose, Lips)', artist: '태양 (TAEYANG)', album: 'RISE'},
      {title: '봄날 (Spring Day)', artist: 'BTS', album: 'YOU NEVER WALK ALONE'},
      {title: '예뻤어 (You Were Beautiful)', artist: 'DAY6', album: 'SUNRISE'},
      {title: 'Ditto', artist: 'NewJeans', album: 'OMG'},
      {title: 'Fine', artist: '태연 (TAEYEON)', album: 'My Voice'},
      {title: '그리워하다 (Missing You)', artist: '비투비 (BTOB)', album: 'Brother Act.'},
      {title: '한 페이지가 될 수 있게', artist: 'DAY6', album: 'The Book of Us : Gravity'},
    ],
    happy__genre_funk: [
      {title: 'September', artist: 'Earth, Wind & Fire', album: 'The Best of Earth, Wind & Fire'},
      {title: 'Treasure', artist: 'Bruno Mars', album: 'Unorthodox Jukebox'},
      {title: 'Get Lucky', artist: 'Daft Punk & Pharrell Williams', album: 'Random Access Memories'},
      {title: 'Celebration', artist: 'Kool & The Gang', album: 'Celebrate!'},
      {title: 'Sir Duke', artist: 'Stevie Wonder', album: 'Songs in the Key of Life'},
      {title: 'Le Freak', artist: 'CHIC', album: "C'est Chic"},
      {title: 'Signed, Sealed, Delivered (I’m Yours)', artist: 'Stevie Wonder', album: 'Signed, Sealed & Delivered'},
      {title: '24K Magic', artist: 'Bruno Mars', album: '24K Magic'},
      {title: 'Cosmic Girl', artist: 'Jamiroquai', album: 'Travelling Without Moving'},
      {title: 'Boogie Wonderland', artist: 'Earth, Wind & Fire', album: 'I Am'},
    ],
    workout__genre_punk: [
      {title: 'American Idiot', artist: 'Green Day', album: 'American Idiot'},
      {title: 'The Middle', artist: 'Jimmy Eat World', album: 'Bleed American'},
      {title: 'Misery Business', artist: 'Paramore', album: 'RIOT!'},
      {title: 'All the Small Things', artist: 'blink-182', album: 'Enema of the State'},
      {title: 'Sk8er Boi', artist: 'Avril Lavigne', album: 'Let Go'},
      {title: 'My Songs Know What You Did In The Dark', artist: 'Fall Out Boy', album: 'Save Rock and Roll'},
      {title: 'The Beginning', artist: 'ONE OK ROCK', album: '人生×僕='},
      {title: "The Kids Aren't Alright", artist: 'The Offspring', album: 'Americana'},
      {title: 'Basket Case', artist: 'Green Day', album: 'Dookie'},
      {title: 'Fat Lip', artist: 'Sum 41', album: 'All Killer No Filler'},
    ],
  };

  const MOOD_QUERY_MAP: Record<string, {ko: string; en: string}> = {
    latest: {ko: '최신 인기 신곡 2025 2026', en: 'new 2025 2026 latest trending'},
    podcast: {ko: '어쿠스틱 토크 라디오 라이브', en: 'acoustic live session chill talk'},
    happy: {ko: '기분 좋아지는 신나는 밝은', en: 'happy upbeat feel good cheerful'},
    workout: {ko: '운동 신나는 강한 비트', en: 'workout gym high energy fast'},
    energy: {ko: '에너지 충전 텐션업 파워', en: 'energetic hype anthem uplifting'},
    chill: {ko: '휴식 잔잔한 감성 편안한', en: 'chill relax mellow laid back'},
    commute: {ko: '출퇴근길 드라이브 청량한', en: 'morning drive upbeat breezy'},
    focus: {ko: '집중 공부 작업 잔잔한', en: 'focus study instrumental calm'},
    romance: {ko: '로맨스 달달한 설레는 사랑', en: 'romantic love sweet dreamy'},
    sleep: {ko: '잠자기 수면 자장가 잔잔한', en: 'sleep calm soft peaceful lullaby'},
    sad: {ko: '슬픔 감성 이별 발라드', en: 'sad emotional heartbreak melancholic'},
    party: {ko: '파티 댄스 신나는 페스티벌', en: 'party dance club anthem'},
  };

  const GENRE_QUERY_MAP: Record<string, {ko: string; en: string}> = {
    genre_pop: {ko: '팝송', en: 'pop'},
    genre_jpop: {ko: '제이팝 일본노래', en: 'j-pop japanese'},
    genre_vocaloid: {ko: '보컬로이드 하츠네 미쿠', en: 'vocaloid hatsune miku deco27'},
    genre_punk: {ko: '펑크 록 밴드', en: 'pop punk rock'},
    genre_funk: {ko: '펑크 그루브 디스코', en: 'funk disco groove'},
    genre_kpop: {ko: '케이팝', en: 'k-pop korean'},
    genre_hiphop: {ko: '힙합 랩', en: 'hip hop rap'},
    genre_rnb: {ko: '알앤비 네오소울', en: 'r&b neo soul'},
    genre_citypop: {ko: '시티팝 레트로', en: 'city pop retro'},
    genre_edm: {ko: '일렉트로닉 EDM 하우스', en: 'edm electronic house'},
    genre_jazz: {ko: '재즈 어쿠스틱', en: 'vocal jazz acoustic'},
  };

  const BROADCAST_TITLE_RE =
    /스케치북|불후의 명곡|뮤직뱅크|인기가요|엠카운트다운|음악중심|더 쇼|KBS|SBS|MBC|Mnet|방송|teaser|티저/i;

  const HOME_CACHE_FILE = path.join(os.tmpdir(), 'sona-home-category-cache-v5.json');
  const HOME_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const RECENT_CACHE_TTL_MS = 2 * 60 * 60 * 1000;
  const homeCategoryCache = new Map<string, {items: FederatedSearchItem[]; expiresAt: number}>();
  const homeCategoryInFlight = new Map<string, Promise<FederatedSearchItem[]>>();
  let cachePersistTimer: NodeJS.Timeout | null = null;

  function schedulePersistHomeCache(): void {
    if (cachePersistTimer) return;
    cachePersistTimer = setTimeout(() => {
      cachePersistTimer = null;
      const serialized: Record<string, {items: FederatedSearchItem[]; expiresAt: number}> = {};
      const now = Date.now();
      for (const [k, v] of homeCategoryCache.entries()) {
        if (v.expiresAt > now && v.items.length > 0) {
          serialized[k] = v;
        }
      }
      void fs.writeFile(HOME_CACHE_FILE, JSON.stringify(serialized), 'utf8').catch(() => {});
    }, 1200);
  }

  async function loadPersistedHomeCache(): Promise<void> {
    try {
      const raw = await fs.readFile(HOME_CACHE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Record<
        string,
        {items?: FederatedSearchItem[]; expiresAt?: number}
      >;
      const now = Date.now();
      for (const [key, entry] of Object.entries(parsed)) {
        const isLatestBucket = key === 'latest' || key.startsWith('latest__');
        if (
          (key === 'latest' || HOME_CATEGORY_BANK[key] || HOME_COMBO_BANK[key] || key.includes('__')) &&
          Array.isArray(entry?.items) &&
          entry.items.length > 0 &&
          typeof entry.expiresAt === 'number' &&
          entry.expiresAt > now
        ) {
          const validItems = isLatestBucket
            ? entry.items.filter(
                (it) => typeof it.publishedAgeDays === 'number' && it.publishedAgeDays < 60,
              )
            : entry.items;
          if (validItems.length > 0) {
            homeCategoryCache.set(key, {items: validItems, expiresAt: entry.expiresAt});
          }
        }
      }
    } catch {
      // ignore missing or corrupt cache file
    }
  }

  async function resolveHomeSeedTrack(
    seed: HomeSongSeed,
    categoryId: string,
    index: number,
  ): Promise<FederatedSearchItem | null> {
    const searchStr = seed.query || `${seed.title} ${seed.artist} official audio`;
    const [ytRes, itunesRes] = await Promise.allSettled([
      searchYouTubeResults(searchStr, 'youtube_music', 3800),
      fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(`${seed.title} ${seed.artist}`)}&media=music&entity=song&limit=2`,
        {signal: AbortSignal.timeout(2800)},
      ).then((r) => (r.ok ? r.json() : null)),
    ]);

    let ytList = ytRes.status === 'fulfilled' ? ytRes.value : [];
    let bestYt: FederatedSearchItem | undefined =
      ytList.find((item) => {
        if (!item.videoId) return false;
        if (item.durationSec && (item.durationSec < 70 || item.durationSec > 660)) return false;
        if (NON_SONG_TITLE_RE.test(item.title)) return false;
        if (!seed.preferLive && BROADCAST_TITLE_RE.test(item.title)) return false;
        return true;
      }) ||
      ytList.find((item) => item.videoId && (!item.durationSec || item.durationSec <= 660)) ||
      ytList[0];

    if (!bestYt?.videoId) {
      const fallbackYt = await searchYouTubeResults(
        `${seed.title} ${seed.artist}`,
        'youtube',
        2800,
      ).catch(() => []);
      ytList = fallbackYt;
      bestYt =
        ytList.find((item) => {
          if (!item.videoId) return false;
          if (item.durationSec && (item.durationSec < 70 || item.durationSec > 660)) return false;
          if (NON_SONG_TITLE_RE.test(item.title)) return false;
          return true;
        }) || ytList.find((item) => Boolean(item.videoId));
    }

    let itunesArt = '';
    let itunesPreview = '';
    let itunesDuration = 0;
    if (itunesRes.status === 'fulfilled' && itunesRes.value?.results?.[0]) {
      const top = itunesRes.value.results[0] as {
        artworkUrl100?: string;
        previewUrl?: string;
        trackTimeMillis?: number;
      };
      if (top.artworkUrl100) {
        itunesArt = top.artworkUrl100.replace('100x100bb', '600x600bb');
      }
      if (top.previewUrl) itunesPreview = top.previewUrl;
      if (top.trackTimeMillis) itunesDuration = Math.round(top.trackTimeMillis / 1000);
    }

    if (!bestYt?.videoId && !itunesPreview) return null;

    const videoId = bestYt?.videoId;
    const artworkUrl =
      itunesArt ||
      bestYt?.artworkUrl ||
      (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '');

    return {
      id: `home-${categoryId}-${index}-${videoId || index}`,
      title: seed.title,
      artist: seed.artist,
      album: seed.album,
      platform: videoId ? 'youtube_music' : 'catalog_search',
      artworkUrl,
      durationSec: bestYt?.durationSec || itunesDuration || 205,
      previewUrl: itunesPreview,
      externalUrl: videoId
        ? `https://music.youtube.com/watch?v=${videoId}`
        : `https://music.youtube.com/search?q=${encodeURIComponent(`${seed.title} ${seed.artist}`)}`,
      sourceLabel: '카테고리 추천',
      videoId,
    };
  }

  const RECENT_VIDEO_FILTER_RE =
    /teaser|티저|preview|하이라이트|highlight medley|reaction|리액션|shorts|#shorts|1시간|1 hour|2시간|playlist|플레이리스트|모음|compilation|karaoke|노래방|mr 제거|instrumental loop|type beat|making|메이킹|behind|비하인드/i;

  const RECENT_GENRE_QUERIES: Record<string, string[]> = {
    all: ['Official MV 신곡', 'kpop Official MV', 'Official Music Video pop', 'jpop Official Music Video'],
    genre_pop: ['Official Music Video pop', 'new pop official music video', 'pop official audio'],
    genre_jpop: ['jpop Official Music Video', 'J-POP MV 公式', 'japanese music video'],
    genre_vocaloid: ['初音ミク MV', '重音テト MV', 'vocaloid original MV'],
    genre_punk: ['pop punk Official Music Video', 'rock Official Music Video'],
    genre_funk: ['funk music official video', 'disco funk official audio'],
    genre_kpop: ['kpop Official MV', '신곡 Official MV', '케이팝 신곡 뮤비'],
    genre_hiphop: ['hip hop Official Music Video', '국힙 신곡 MV'],
    genre_rnb: ['R&B Official Music Video', '알앤비 신곡'],
    genre_citypop: ['city pop MV', '시티팝 신곡'],
    genre_edm: ['EDM Official Music Video', 'house electronic official music video'],
    genre_jazz: ['jazz session official', 'vocal jazz new'],
  };

  async function buildRecentTwoMonthTracks(
    genreId: string,
    options?: {forceRefresh?: boolean},
  ): Promise<FederatedSearchItem[]> {
    const cacheKey = genreId === 'all' ? 'latest' : `latest__${genreId}`;
    const now = Date.now();
    const cached = homeCategoryCache.get(cacheKey);
    if (!options?.forceRefresh && cached && cached.expiresAt > now && cached.items.length >= 6) {
      return cached.items.slice(0, 10);
    }

    if (!options?.forceRefresh) {
      const pending = homeCategoryInFlight.get(cacheKey);
      if (pending) {
        const res = await pending;
        if (res.length > 0) return res.slice(0, 10);
      }
    }

    const promise = (async () => {
      const queries = RECENT_GENRE_QUERIES[genreId] || RECENT_GENRE_QUERIES.all;
      const pool: FederatedSearchItem[] = [];
      const seenVids = new Set<string>();
      const seenNorms = new Set<string>();

      const pushRecent = (raw: FederatedSearchItem, forcedTitle?: string, forcedArtist?: string, forcedAlbum?: string) => {
        if (!raw.videoId || seenVids.has(raw.videoId)) return;
        // Strict < 2 months (< 60 days) requirement
        if (typeof raw.publishedAgeDays !== 'number' || raw.publishedAgeDays >= 60) return;
        if (raw.durationSec < 75 || raw.durationSec > 480) return;
        if (
          NON_SONG_TITLE_RE.test(raw.title) ||
          BROADCAST_TITLE_RE.test(raw.title) ||
          RECENT_VIDEO_FILTER_RE.test(raw.title)
        ) {
          return;
        }
        if (genreId === 'genre_funk' && /phonk/i.test(raw.title)) return;

        const cleaned = cleanSongMeta(forcedTitle || raw.title, forcedArtist || raw.artist);
        const norm = normalizeMatchTokens(`${cleaned.title} ${cleaned.artist}`);
        if (!norm || seenNorms.has(norm)) return;
        seenVids.add(raw.videoId);
        seenNorms.add(norm);

        pool.push({
          ...raw,
          id: `recent-${cacheKey}-${pool.length}-${raw.videoId}`,
          title: cleaned.title,
          artist: cleaned.artist,
          album: forcedAlbum || raw.publishedText || '최근 2개월 신곡',
          sourceLabel: raw.publishedText ? `최신 · ${raw.publishedText}` : '2개월 미만 신곡',
        });
      };

      // For general "최신", also pull Apple Music RSS songs released within the last 60 days and verify <60d MVs on YouTube
      const appleMatchesPromise =
        genreId === 'all' || genreId === 'genre_kpop' || genreId === 'genre_pop' || genreId === 'genre_jpop'
          ? (async () => {
              const cutoffDate = new Date(Date.now() - 59 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
              const feeds =
                genreId === 'genre_pop'
                  ? ['https://rss.marketingtools.apple.com/api/v2/us/music/most-played/25/songs.json']
                  : genreId === 'genre_jpop'
                    ? ['https://rss.marketingtools.apple.com/api/v2/jp/music/most-played/25/songs.json']
                    : [
                        'https://rss.marketingtools.apple.com/api/v2/kr/music/most-played/25/songs.json',
                        'https://rss.marketingtools.apple.com/api/v2/us/music/most-played/15/songs.json',
                      ];

              const feedRes = await Promise.allSettled(
                feeds.map((u) => fetch(u, {signal: AbortSignal.timeout(2800)}).then((r) => (r.ok ? r.json() : null))),
              );
              const freshSongs: Array<{title: string; artist: string; releaseDate: string}> = [];
              const seenSeed = new Set<string>();
              for (const res of feedRes) {
                if (res.status !== 'fulfilled' || !res.value) continue;
                const rows = (
                  res.value as {feed?: {results?: Array<{name?: string; artistName?: string; releaseDate?: string}>}}
                )?.feed?.results;
                if (!Array.isArray(rows)) continue;
                for (const r of rows) {
                  const rd = (r.releaseDate || '').trim();
                  if (!rd || rd < cutoffDate) continue;
                  const title = (r.name || '').trim();
                  const artist = (r.artistName || '').trim();
                  if (!title || !artist) continue;
                  const key = normalizeMatchTokens(`${title} ${artist}`);
                  if (!key || seenSeed.has(key)) continue;
                  seenSeed.add(key);
                  freshSongs.push({title, artist, releaseDate: rd});
                }
              }
              freshSongs.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
              const resolvedApple = await Promise.allSettled(
                freshSongs.slice(0, 6).map(async (song) => {
                  const ytList = await searchYouTubeResults(
                    `${song.title} ${song.artist} MV`,
                    'youtube_recent_month',
                    3800,
                  );
                  const best = ytList.find(
                    (it) =>
                      typeof it.publishedAgeDays === 'number' &&
                      it.publishedAgeDays < 60 &&
                      it.durationSec >= 75 &&
                      it.durationSec <= 480 &&
                      !RECENT_VIDEO_FILTER_RE.test(it.title),
                  );
                  return best ? {best, song} : null;
                }),
              );
              return resolvedApple
                .filter(
                  (r): r is PromiseFulfilledResult<{best: FederatedSearchItem; song: {title: string; artist: string; releaseDate: string}}> =>
                    r.status === 'fulfilled' && Boolean(r.value),
                )
                .map((r) => r.value);
            })().catch(() => [])
          : Promise.resolve([]);

      const ytRecentPromise = Promise.allSettled(
        queries.map((q) => searchYouTubeResults(q, 'youtube_recent_month', 4200)),
      );

      const [appleHits, ytBatches] = await Promise.all([appleMatchesPromise, ytRecentPromise]);

      for (const hit of appleHits) {
        pushRecent(hit.best, hit.song.title, hit.song.artist, hit.song.releaseDate);
      }

      const rawYtItems: FederatedSearchItem[] = [];
      for (const batch of ytBatches) {
        if (batch.status === 'fulfilled') rawYtItems.push(...batch.value);
      }
      if (options?.forceRefresh) {
        rawYtItems.sort(() => Math.random() - 0.5);
      } else {
        rawYtItems.sort((a, b) => (a.publishedAgeDays ?? 99) - (b.publishedAgeDays ?? 99));
      }
      for (const item of rawYtItems) {
        pushRecent(item);
        if (pool.length >= 12) break;
      }

      // If sparse for niche genres, run upload-date-sorted search still strictly filtered to < 60 days
      if (pool.length < 8) {
        const extraBatches = await Promise.allSettled(
          queries.slice(0, 2).map((q) => searchYouTubeResults(q, 'youtube_sort_date', 4000)),
        );
        for (const batch of extraBatches) {
          if (batch.status !== 'fulfilled') continue;
          for (const item of batch.value) {
            pushRecent(item);
            if (pool.length >= 12) break;
          }
        }
      }

      const finalItems = pool.slice(0, 10);
      if (finalItems.length > 0) {
        homeCategoryCache.set(cacheKey, {
          items: finalItems,
          expiresAt: Date.now() + RECENT_CACHE_TTL_MS,
        });
        schedulePersistHomeCache();
        return finalItems;
      }
      return cached?.items || [];
    })().finally(() => {
      homeCategoryInFlight.delete(cacheKey);
    });

    if (!options?.forceRefresh) {
      homeCategoryInFlight.set(cacheKey, promise);
    }

    return promise;
  }

  async function getOrBuildHomeCategoryTracks(
    categoryId: string,
    options?: {forceRefresh?: boolean; maxCount?: number},
  ): Promise<FederatedSearchItem[]> {
    if (categoryId === 'latest') {
      const recent = await buildRecentTwoMonthTracks('all', {forceRefresh: options?.forceRefresh});
      return recent.slice(0, options?.maxCount ?? 10);
    }

    const key = HOME_CATEGORY_BANK[categoryId] ? categoryId : 'all';
    const maxCount = options?.maxCount ?? 10;
    const now = Date.now();
    const cached = homeCategoryCache.get(key);
    if (
      !options?.forceRefresh &&
      cached &&
      cached.expiresAt > now &&
      cached.items.length >= Math.min(maxCount, 6)
    ) {
      return cached.items.slice(0, maxCount);
    }

    if (!options?.forceRefresh) {
      const pending = homeCategoryInFlight.get(key);
      if (pending) {
        const res = await pending;
        if (res.length > 0) {
          return res.slice(0, maxCount);
        }
      }
    }

    const promise = (async () => {
      // Fast refresh path when we already have resolved tracks: shuffle + pull fresh YouTube Radio Mix tracks
      if (options?.forceRefresh && cached && cached.items.length >= 6) {
        const shuffledCached = [...cached.items].sort(() => Math.random() - 0.5);
        const anchor = shuffledCached.find((t) => Boolean(t.videoId));
        if (anchor?.videoId) {
          try {
            const radioExtras = await Promise.race([
              fetchYouTubeRadioMix(anchor.videoId),
              new Promise<FederatedSearchItem[]>((resolve) => setTimeout(() => resolve([]), 3200)),
            ]);
            const seenVids = new Set(shuffledCached.map((v) => v.videoId).filter(Boolean));
            const extraClean = radioExtras
              .filter(
                (r) =>
                  r.videoId &&
                  !seenVids.has(r.videoId) &&
                  !NON_SONG_TITLE_RE.test(r.title) &&
                  !BROADCAST_TITLE_RE.test(r.title),
              )
              .slice(0, 4)
              .map((r) => {
                const cleaned = cleanSongMeta(r.title, r.artist);
                return {
                  ...r,
                  title: cleaned.title,
                  artist: cleaned.artist,
                  sourceLabel: '카테고리 추천',
                };
              });
            const mixed = [...extraClean, ...shuffledCached].slice(0, 10);
            homeCategoryCache.set(key, {items: mixed, expiresAt: Date.now() + HOME_CACHE_TTL_MS});
            schedulePersistHomeCache();
            return mixed;
          } catch {
            // fallback to shuffled cached items
          }
        }
        homeCategoryCache.set(key, {
          items: shuffledCached,
          expiresAt: Date.now() + HOME_CACHE_TTL_MS,
        });
        schedulePersistHomeCache();
        return shuffledCached;
      }

      const baseSeeds = HOME_CATEGORY_BANK[key] || HOME_CATEGORY_BANK.all;
      let seedsToResolve: HomeSongSeed[] = options?.forceRefresh
        ? [...baseSeeds].sort(() => Math.random() - 0.5)
        : [...baseSeeds];

      // For default Home ("all"), blend live recent trending chart hits (KR + US Apple Music RSS) with curated latest tracks
      if (key === 'all') {
        try {
          const [krFeed, usFeed] = await Promise.allSettled([
            fetch('https://rss.marketingtools.apple.com/api/v2/kr/music/most-played/10/songs.json', {
              signal: AbortSignal.timeout(3000),
            }).then((r) => (r.ok ? r.json() : null)),
            fetch('https://rss.marketingtools.apple.com/api/v2/us/music/most-played/8/songs.json', {
              signal: AbortSignal.timeout(3000),
            }).then((r) => (r.ok ? r.json() : null)),
          ]);
          const liveItems: Array<{seed: HomeSongSeed; releaseDate: string}> = [];
          const seenLive = new Set<string>();
          const minYear = 2023;
          const ingestChart = (feedRes: PromiseSettledResult<unknown>) => {
            if (feedRes.status !== 'fulfilled' || !feedRes.value) return;
            const results = (
              feedRes.value as {
                feed?: {results?: Array<{name?: string; artistName?: string; releaseDate?: string}>};
              }
            )?.feed?.results;
            if (!Array.isArray(results)) return;
            for (const item of results) {
              const title = (item.name || '').trim();
              const artist = (item.artistName || '').trim();
              if (!title || !artist) continue;
              const releaseDate = (item.releaseDate || '').trim();
              const relYear = Number(releaseDate.slice(0, 4)) || 2025;
              if (relYear < minYear) continue;
              const norm = normalizeMatchTokens(`${title} ${artist}`);
              if (!norm || seenLive.has(norm)) continue;
              seenLive.add(norm);
              liveItems.push({
                releaseDate,
                seed: {
                  title,
                  artist,
                  album: '최신 인기 차트',
                  query: `${title} ${artist} official audio`,
                },
              });
            }
          };
          ingestChart(krFeed);
          ingestChart(usFeed);

          const liveSeeds = liveItems.map((entry) => entry.seed);

          if (liveSeeds.length > 0) {
            const combined: HomeSongSeed[] = [];
            const seenCombined = new Set<string>();
            const liveLimit = 5;
            const topLive = options?.forceRefresh
              ? [...liveSeeds].sort(() => Math.random() - 0.5).slice(0, liveLimit)
              : liveSeeds.slice(0, liveLimit);
            for (const s of [...topLive, ...seedsToResolve]) {
              const norm = normalizeMatchTokens(`${s.title} ${s.artist}`);
              if (!norm || seenCombined.has(norm)) continue;
              seenCombined.add(norm);
              combined.push(s);
            }
            seedsToResolve = combined;
          }
        } catch {
          // keep curated latest seeds on chart fetch timeout
        }
      }

      // Always build full 10-track batch once so overview & category switches share the exact same cache
      const resolved = await Promise.all(
        seedsToResolve
          .slice(0, 10)
          .map((seed, idx) => resolveHomeSeedTrack(seed, key, idx).catch(() => null)),
      );
      const valid = resolved.filter((x): x is FederatedSearchItem => Boolean(x));

      // On manual refresh, append fresh related tracks via YouTube Radio Mix
      if (options?.forceRefresh && valid[0]?.videoId) {
        try {
          const radioExtras = await fetchYouTubeRadioMix(valid[0].videoId);
          const seenVids = new Set(valid.map((v) => v.videoId).filter(Boolean));
          const extraClean = radioExtras
            .filter((r) => r.videoId && !seenVids.has(r.videoId) && !NON_SONG_TITLE_RE.test(r.title))
            .slice(0, 4)
            .map((r) => {
              const cleaned = cleanSongMeta(r.title, r.artist);
              return {...r, title: cleaned.title, artist: cleaned.artist, sourceLabel: '카테고리 추천'};
            });
          if (extraClean.length > 0) {
            const mixed = [...extraClean, ...valid].slice(0, 10);
            homeCategoryCache.set(key, {items: mixed, expiresAt: Date.now() + HOME_CACHE_TTL_MS});
            schedulePersistHomeCache();
            return mixed;
          }
        } catch {
          // ignore radio expansion error
        }
      }

      if (valid.length > 0) {
        const existing = homeCategoryCache.get(key)?.items || [];
        if (valid.length >= existing.length || options?.forceRefresh) {
          homeCategoryCache.set(key, {items: valid, expiresAt: Date.now() + HOME_CACHE_TTL_MS});
          schedulePersistHomeCache();
        }
        return valid;
      }
      return cached?.items || [];
    })().finally(() => {
      homeCategoryInFlight.delete(key);
    });

    if (!options?.forceRefresh) {
      homeCategoryInFlight.set(key, promise);
    }

    const result = await promise;
    return result.slice(0, maxCount);
  }

  async function warmAllHomeCategories(): Promise<void> {
    await loadPersistedHomeCache();
    const allIds = ['all', ...HOME_MOOD_ORDER, ...HOME_GENRE_ORDER];
    const now = Date.now();
    const missingIds = allIds.filter((id) => {
      const c = homeCategoryCache.get(id);
      return !c || c.expiresAt <= now || c.items.length < 6;
    });
    for (let i = 0; i < missingIds.length; i += 2) {
      const chunk = missingIds.slice(i, i + 2);
      await Promise.allSettled(
        chunk.map((catId) => getOrBuildHomeCategoryTracks(catId, {maxCount: 10})),
      );
    }
  }

  async function getOrBuildMoodGenreTracks(
    moodId: string,
    genreId: string,
    options?: {forceRefresh?: boolean},
  ): Promise<FederatedSearchItem[]> {
    if (moodId === 'all' && genreId === 'all') {
      return getOrBuildHomeCategoryTracks('all', {forceRefresh: options?.forceRefresh, maxCount: 10});
    }
    if (moodId === 'latest') {
      return buildRecentTwoMonthTracks(genreId, {forceRefresh: options?.forceRefresh});
    }
    if (moodId === 'all') {
      return getOrBuildHomeCategoryTracks(genreId, {forceRefresh: options?.forceRefresh, maxCount: 10});
    }
    if (genreId === 'all') {
      return getOrBuildHomeCategoryTracks(moodId, {forceRefresh: options?.forceRefresh, maxCount: 10});
    }

    const comboKey = `${moodId}__${genreId}`;
    const now = Date.now();
    const cached = homeCategoryCache.get(comboKey);
    if (!options?.forceRefresh && cached && cached.expiresAt > now && cached.items.length >= 6) {
      return cached.items.slice(0, 10);
    }

    if (!options?.forceRefresh) {
      const pending = homeCategoryInFlight.get(comboKey);
      if (pending) {
        const res = await pending;
        if (res.length > 0) return res.slice(0, 10);
      }
    }

    const promise = (async () => {
      // Fast refresh when already cached
      if (options?.forceRefresh && cached && cached.items.length >= 6) {
        const shuffled = [...cached.items].sort(() => Math.random() - 0.5);
        const anchor = shuffled.find((t) => Boolean(t.videoId));
        if (anchor?.videoId) {
          try {
            const radioExtras = await Promise.race([
              fetchYouTubeRadioMix(anchor.videoId),
              new Promise<FederatedSearchItem[]>((resolve) => setTimeout(() => resolve([]), 3200)),
            ]);
            const seenVids = new Set(shuffled.map((v) => v.videoId).filter(Boolean));
            const extraClean = radioExtras
              .filter(
                (r) =>
                  r.videoId &&
                  !seenVids.has(r.videoId) &&
                  !NON_SONG_TITLE_RE.test(r.title) &&
                  !BROADCAST_TITLE_RE.test(r.title),
              )
              .slice(0, 3)
              .map((r) => {
                const cleaned = cleanSongMeta(r.title, r.artist);
                return {...r, title: cleaned.title, artist: cleaned.artist, sourceLabel: '맞춤 조합 추천'};
              });
            const mixed = [...extraClean, ...shuffled].slice(0, 10);
            homeCategoryCache.set(comboKey, {items: mixed, expiresAt: Date.now() + HOME_CACHE_TTL_MS});
            schedulePersistHomeCache();
            return mixed;
          } catch {
            // ignore radio expansion error
          }
        }
        homeCategoryCache.set(comboKey, {items: shuffled, expiresAt: Date.now() + HOME_CACHE_TTL_MS});
        schedulePersistHomeCache();
        return shuffled;
      }

      // 1) Use curated Mood x Genre combo bank when available
      const curatedSeeds = HOME_COMBO_BANK[comboKey];
      if (curatedSeeds && curatedSeeds.length > 0) {
        const seeds = options?.forceRefresh
          ? [...curatedSeeds].sort(() => Math.random() - 0.5)
          : curatedSeeds;
        const resolved = await Promise.all(
          seeds.slice(0, 10).map((seed, idx) => resolveHomeSeedTrack(seed, comboKey, idx).catch(() => null)),
        );
        const valid = resolved.filter((x): x is FederatedSearchItem => Boolean(x));
        if (valid.length >= 6) {
          homeCategoryCache.set(comboKey, {items: valid, expiresAt: Date.now() + HOME_CACHE_TTL_MS});
          schedulePersistHomeCache();
          return valid.slice(0, 10);
        }
      }

      // 2) Dynamic Mood x Genre query blend across YouTube Music + Deezer + YouTube Song
      const moodQ = MOOD_QUERY_MAP[moodId] || {ko: '', en: moodId};
      const genreQ = GENRE_QUERY_MAP[genreId] || {ko: '', en: genreId.replace(/^genre_/, '')};
      const queryEn = `${moodQ.en} ${genreQ.en}`.trim();
      const queryKo = `${moodQ.ko} ${genreQ.ko} 노래`.trim();

      const [ytMusicRes, ytSongRes, deezerRes] = await Promise.allSettled([
        searchYouTubeResults(`${queryEn} song`, 'youtube_music', 4200),
        searchYouTubeResults(queryKo, 'youtube_song', 4200),
        searchDeezerThemeTracks([queryEn, `${genreQ.en} ${moodQ.en}`]),
      ]);

      const pool: FederatedSearchItem[] = [];
      const seenKeys = new Set<string>();
      const seenVids = new Set<string>();

      const pushUnique = (raw: FederatedSearchItem) => {
        if (!raw.title || !raw.artist) return;
        if (raw.durationSec && (raw.durationSec < 75 || raw.durationSec > 660)) return;
        if (NON_SONG_TITLE_RE.test(raw.title) || BROADCAST_TITLE_RE.test(raw.title)) return;
        if (raw.videoId && seenVids.has(raw.videoId)) return;
        const cleaned = cleanSongMeta(raw.title, raw.artist);
        const norm = normalizeMatchTokens(`${cleaned.title} ${cleaned.artist}`);
        if (!norm || seenKeys.has(norm)) return;
        seenKeys.add(norm);
        if (raw.videoId) seenVids.add(raw.videoId);
        pool.push({
          ...raw,
          id: `combo-${comboKey}-${pool.length}-${raw.videoId || pool.length}`,
          title: cleaned.title,
          artist: cleaned.artist,
          sourceLabel: '맞춤 조합 추천',
        });
      };

      if (ytMusicRes.status === 'fulfilled') ytMusicRes.value.forEach(pushUnique);
      if (deezerRes.status === 'fulfilled') deezerRes.value.forEach(pushUnique);
      if (ytSongRes.status === 'fulfilled') ytSongRes.value.forEach(pushUnique);

      // Top up cleanly from base genre tracks if sparse so user always gets 10 playable songs
      if (pool.length < 10) {
        const genreFallback = await getOrBuildHomeCategoryTracks(genreId, {maxCount: 10}).catch(() => []);
        genreFallback.forEach(pushUnique);
      }

      const finalList = pool.slice(0, 10);
      if (finalList.length > 0) {
        homeCategoryCache.set(comboKey, {items: finalList, expiresAt: Date.now() + HOME_CACHE_TTL_MS});
        schedulePersistHomeCache();
      }
      return finalList;
    })().finally(() => {
      homeCategoryInFlight.delete(comboKey);
    });

    if (!options?.forceRefresh) {
      homeCategoryInFlight.set(comboKey, promise);
    }

    return promise;
  }

  app.get('/api/home-category-tracks', async (req, res) => {
    const mood = typeof req.query.mood === 'string' ? req.query.mood.trim() : '';
    const genre = typeof req.query.genre === 'string' ? req.query.genre.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'all';
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

    try {
      if (mood || genre) {
        const m = mood || 'all';
        const g = genre || 'all';
        const items = await getOrBuildMoodGenreTracks(m, g, {forceRefresh});
        res.json({category: `${m}__${g}`, mood: m, genre: g, items});
        return;
      }
      const items = await getOrBuildHomeCategoryTracks(category, {forceRefresh, maxCount: 10});
      res.json({category, items});
    } catch {
      const fallbackKey = mood && genre ? `${mood}__${genre}` : category;
      res.json({category: fallbackKey, items: homeCategoryCache.get(fallbackKey)?.items || []});
    }
  });

  app.get('/api/home-categories-overview', async (req, res) => {
    try {
      const group = typeof req.query.group === 'string' ? req.query.group.trim() : 'all';
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const rawLimit = Number(req.query.limit);
      const limit = Number.isFinite(rawLimit) ? Math.min(10, Math.max(1, Math.floor(rawLimit))) : 6;
      const targetIds =
        group === 'moods'
          ? ['all', ...HOME_MOOD_ORDER]
          : group === 'genres'
            ? [...HOME_GENRE_ORDER]
            : ['all', ...HOME_MOOD_ORDER, ...HOME_GENRE_ORDER];

      const out: Record<string, FederatedSearchItem[]> = {};
      const batchSize = forceRefresh ? 4 : 3;
      for (let i = 0; i < targetIds.length; i += batchSize) {
        const chunk = targetIds.slice(i, i + batchSize);
        const batchResults = await Promise.all(
          chunk.map(async (catId) => {
            const items = await getOrBuildHomeCategoryTracks(catId, {
              forceRefresh,
              maxCount: limit,
            }).catch(() => homeCategoryCache.get(catId)?.items?.slice(0, limit) || []);
            return [catId, items.slice(0, limit)] as const;
          }),
        );
        for (const [catId, items] of batchResults) {
          out[catId] = items;
        }
      }
      res.json({categories: out});
    } catch {
      res.status(500).json({error: '카테고리별 추천곡 목록을 불러오지 못했습니다.'});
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

      // Try catalog preview match only when metadata/artwork is still missing
      if (!directStreamUrl && (!artworkUrl || !title || artist.includes('Link') || artist.includes('Creator'))) {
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

  // Extract genuine full-length MP3 bytes for offline encrypted storage (fast <=10s pipeline)
  app.post('/api/extract-mp3', async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title : 'Untitled Track';
    const artist = typeof req.body?.artist === 'string' ? req.body.artist : 'Unknown Artist';
    const album = typeof req.body?.album === 'string' ? req.body.album : 'Music';
    const sourceUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : '';
    const directStreamUrl = typeof req.body?.directStreamUrl === 'string' ? req.body.directStreamUrl : '';
    const expectedDurationSec = Number(req.body?.durationSec) || 180;
    const cleanedMeta = cleanSongMeta(title, artist);
    const cacheKey = `${title.trim().toLowerCase()}|${artist.trim().toLowerCase()}|${sourceUrl}`;
    const normCacheKey = `norm|${normalizeMatchTokens(cleanedMeta.title)}|${normalizeMatchTokens(cleanedMeta.artist)}`;

    try {
      const cached = getCachedExtractedMp3(cacheKey) || getCachedExtractedMp3(normCacheKey);
      if (cached) {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('X-Audio-Origin', 'direct-stream');
        res.setHeader('X-Audio-Duration', String(cached.durationSec));
        res.setHeader('X-Audio-Bitrate', '320');
        res.send(cached.mp3Buffer);
        return;
      }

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
        // Fallback: buffer fetch for direct progressive streams (ignore HLS manifests)
        const {buffer, contentType} = await fetchBufferWithLimit(
          fullMatch.streamUrl,
          65 * 1024 * 1024,
        );
        const ctLower = contentType.toLowerCase();
        if (ctLower.includes('mpegurl') || buffer.subarray(0, 16).toString('utf8').includes('#EXTM3U')) {
          throw new Error(`"${title}" 곡의 암호화되지 않은 전체 음원 스트림을 불러오지 못했습니다.`);
        }
        let ext = 'm4a';
        if ((ctLower.includes('mpeg') && !ctLower.includes('mpegurl')) || /\.mp3(\?|$)/i.test(fullMatch.streamUrl)) {
          ext = 'mp3';
        } else if (ctLower.includes('mp4') || /\.mp4(\?|$)/i.test(fullMatch.streamUrl)) ext = 'mp4';
        else if (ctLower.includes('webm') || /\.webm(\?|$)/i.test(fullMatch.streamUrl)) ext = 'webm';
        else if (ctLower.includes('wav')) ext = 'wav';
        else if (ctLower.includes('ogg')) ext = 'ogg';

        const transcoded = await transcodeBufferToMp3(buffer, ext, {title, artist, album});
        mp3Buffer = transcoded.mp3Buffer;
        durationSec = transcoded.durationSec;
      }

      setCachedExtractedMp3(cacheKey, mp3Buffer, durationSec);
      if (normCacheKey !== 'norm||') {
        setCachedExtractedMp3(normCacheKey, mp3Buffer, durationSec);
      }

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('X-Audio-Origin', 'direct-stream');
      res.setHeader('X-Audio-Duration', String(durationSec));
      res.setHeader('X-Audio-Bitrate', '320');
      res.send(mp3Buffer);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      const safeMsg =
        rawMsg && !rawMsg.includes('/usr/bin/') && !rawMsg.includes('/tmp/')
          ? rawMsg
          : `"${title}" 곡의 전체 음원 MP3 변환에 실패했습니다. 다른 버전 또는 검색 결과를 선택해 주세요.`;
      res.status(422).json({error: safeMsg});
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
      : 'Music';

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

  // Export zero-framework standalone single-file index.html (double-clickable file:// & Vercel static ready)
  app.get('/api/export-standalone-html', async (_req, res) => {
    try {
      const htmlPath = path.resolve(__dirname, 'github-vercel', 'index.html');
      const data = await fs.readFile(htmlPath);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="index.html"');
      res.setHeader('Content-Length', String(data.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(data);
    } catch {
      res.status(500).json({error: '단일 index.html 파일을 불러오지 못했습니다.'});
    }
  });

  // Export clean zero-framework GitHub + Vercel static ZIP (index.html + README.md + LICENSE only)
  app.get('/api/export-github-bundle', async (_req, res) => {
    const outZip = path.join(os.tmpdir(), `sona-vault-github-${Date.now()}-${crypto.randomUUID()}.zip`);
    const pythonZipScript = `
import os, sys, zipfile
root = sys.argv[1]
out_zip = sys.argv[2]
files = [
    (os.path.join(root, 'github-vercel', 'index.html'), 'index.html'),
    (os.path.join(root, 'github-vercel', 'README.md'), 'README.md'),
    (os.path.join(root, 'LICENSE'), 'LICENSE'),
]
api_dir = os.path.join(root, 'github-vercel', 'api')
if os.path.isdir(api_dir):
    for name in sorted(os.listdir(api_dir)):
        if name.endswith('.js'):
            files.append((os.path.join(api_dir, name), os.path.join('api', name)))
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
    for src, arc in files:
        if os.path.isfile(src):
            zf.write(src, arcname=arc)
`;

    try {
      await execFileAsync('python3', ['-c', pythonZipScript, __dirname, outZip], {
        timeout: 20_000,
      });
      const stat = await fs.stat(outZip);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="sona-vault-github.zip"');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'no-store');
      const data = await fs.readFile(outZip);
      res.send(data);
    } catch {
      res.status(500).json({error: 'GitHub 공유용 압축 파일을 생성하지 못했습니다.'});
    } finally {
      void fs.unlink(outZip).catch(() => {});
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
    setTimeout(() => {
      void warmAllHomeCategories().catch(() => {});
    }, 300);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
