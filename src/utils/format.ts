import type {AudioOrigin, MediaPlatform} from '../types';

export const STUDIO_COVERS = [
  '/src/assets/images/cover_night_session_1795266091808.jpg',
  '/src/assets/images/cover_tape_archive_1795266091750.jpg',
  '/src/assets/images/cover_acoustic_field_1795266092582.jpg',
] as const;

export function pickStudioCover(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return STUDIO_COVERS[hash % STUDIO_COVERS.length];
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getPlatformLabel(platform: MediaPlatform): string {
  switch (platform) {
    case 'youtube':
      return 'YouTube';
    case 'youtube_music':
      return 'YouTube Music';
    case 'melon':
      return 'Melon';
    case 'spotify':
      return 'Spotify';
    case 'soundcloud':
      return 'SoundCloud';
    case 'vimeo':
      return 'Vimeo';
    case 'direct_media':
      return 'Direct Media';
    case 'catalog_search':
      return '음악 검색';
    case 'local_file':
      return '로컬 파일';
    case 'web_video':
    default:
      return 'Web Video';
  }
}

export function getAudioOriginLabel(origin: AudioOrigin): string {
  switch (origin) {
    case 'direct-stream':
      return '원본 스트림 MP3';
    case 'local-transcode':
      return '로컬 변환 MP3';
    case 'catalog-preview':
      return '카탈로그 매칭 MP3';
    case 'ambient-synth':
    default:
      return '스튜디오 오디오 MP3';
  }
}

export function isSafeDisplayUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url.startsWith('/') ||
    url.startsWith('https://') ||
    url.startsWith('http://') ||
    url.startsWith('blob:') ||
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(url)
  );
}
