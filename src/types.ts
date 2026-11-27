export type MediaPlatform =
  | 'youtube'
  | 'youtube_music'
  | 'melon'
  | 'spotify'
  | 'soundcloud'
  | 'vimeo'
  | 'direct_media'
  | 'web_video'
  | 'catalog_search'
  | 'local_file';

export type AudioOrigin = 'direct-stream' | 'catalog-preview' | 'local-transcode' | 'ambient-synth';

export type CurationStrategy =
  | 'balanced'
  | 'energy_rise'
  | 'calm_flow'
  | 'recent_first'
  | 'shuffle';

export interface LyricLine {
  timeSec: number;
  text: string;
}

export interface TrackLyrics {
  synced: boolean;
  lines: LyricLine[];
  plainText: string;
  source: string;
  matchedTitle?: string;
  matchedArtist?: string;
  instrumental?: boolean;
  fetchedAt: number;
  syncOffsetSec?: number;
  syncScale?: number;
  matchedDuration?: number;
  syncVersion?: number;
}

export interface TrackMetadata {
  id: string;
  title: string;
  artist: string;
  album: string;
  platform: MediaPlatform;
  sourceUrl: string;
  artworkUrl: string;
  durationSec: number;
  bitrateKbps: number;
  fileSizeBytes: number;
  audioOrigin: AudioOrigin;
  videoId?: string;
  spotifyTrackId?: string;
  previewUrl?: string;
  addedAt: number;
  offlineCached: boolean;
  playlistOnly?: boolean;
  lyrics?: TrackLyrics;
}

export interface LinkHistoryEntry {
  id: string;
  url: string;
  title: string;
  artist: string;
  platform: MediaPlatform;
  artworkUrl: string;
  trackId: string;
  createdAt: number;
}

export type PlaylistCreationMode = 'similar_expand' | 'library_only' | 'theme_prompt';

export interface CustomPlaylist {
  id: string;
  name: string;
  description: string;
  creationMode?: PlaylistCreationMode;
  themePrompt?: string;
  strategy: CurationStrategy;
  coverUrl: string;
  trackIds: string[];
  seedTrackIds?: string[];
  recommendedCount?: number;
  dislikedTrackIds: string[];
  createdAt: number;
  updatedAt: number;
  syncedPlatforms: Array<{
    platform: 'youtube' | 'spotify' | 'melon';
    externalUrl?: string;
    syncedAt: number;
  }>;
}

export interface SearchCandidate {
  id: string;
  title: string;
  artist: string;
  album: string;
  platform: MediaPlatform;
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

export interface ResolvedLinkResult {
  title: string;
  artist: string;
  album: string;
  platform: MediaPlatform;
  sourceUrl: string;
  artworkUrl: string;
  durationSec: number;
  videoId?: string;
  spotifyTrackId?: string;
  directStreamUrl?: string;
  previewUrl?: string;
}

export interface OAuthStatus {
  youtubeConfigured: boolean;
  spotifyConfigured: boolean;
  youtubeConnected: boolean;
  spotifyConnected: boolean;
  appUrl: string;
}
