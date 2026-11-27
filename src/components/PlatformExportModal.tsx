import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Loader2,
  Music2,
  Radio,
  X,
} from 'lucide-react';
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import type {CustomPlaylist, OAuthStatus, TrackMetadata} from '../types';
import {isSafeDisplayUrl, pickStudioCover} from '../utils/format';

interface PlatformExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  playlist: CustomPlaylist | null;
  tracks: TrackMetadata[];
  onRecordSync: (
    playlistId: string,
    platform: 'youtube' | 'spotify' | 'melon',
    externalUrl?: string,
  ) => void;
  onDownloadOfflinePlaylistBundle: (playlist: CustomPlaylist, tracks: TrackMetadata[]) => void;
}

export const PlatformExportModal: React.FC<PlatformExportModalProps> = ({
  isOpen,
  onClose,
  playlist,
  tracks,
  onRecordSync,
  onDownloadOfflinePlaylistBundle,
}) => {
  const [selectedPlatform, setSelectedPlatform] = useState<'youtube' | 'spotify' | 'melon'>('youtube');
  const [oauthStatus, setOauthStatus] = useState<OAuthStatus | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<{
    url: string;
    appUri?: string;
    count: number;
    unmatchedTitles?: string[];
  } | null>(null);
  const [syncError, setSyncError] = useState('');
  const [copiedText, setCopiedText] = useState(false);
  const [copiedRedirectUri, setCopiedRedirectUri] = useState(false);
  const [pendingAutoExport, setPendingAutoExport] = useState<'youtube' | 'spotify' | null>(null);

  const loadOAuthStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/oauth/status');
      if (resp.ok) {
        setOauthStatus((await resp.json()) as OAuthStatus);
      }
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setSyncResult(null);
    setSyncError('');
    setPendingAutoExport(null);
    void loadOAuthStatus();

    const handleMessage = (event: MessageEvent) => {
      const origin = event.origin;
      if (!origin.endsWith('.run.app') && !origin.includes('localhost')) {
        return;
      }
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        void loadOAuthStatus();
        if (event.data?.provider === 'spotify' || event.data?.provider === 'youtube') {
          setPendingAutoExport(event.data.provider);
        }
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [isOpen, loadOAuthStatus]);

  const youtubeVideoIds = useMemo(() => {
    return tracks.map((t) => t.videoId).filter((id): id is string => Boolean(id));
  }, [tracks]);

  const youtubeInstantQueueUrl = useMemo(() => {
    if (youtubeVideoIds.length > 0) {
      return `https://www.youtube.com/watch_videos?video_ids=${youtubeVideoIds.slice(0, 50).join(',')}`;
    }
    const first = tracks[0];
    if (first) {
      return `https://www.youtube.com/results?search_query=${encodeURIComponent(
        `${first.title} ${first.artist}`,
      )}`;
    }
    return 'https://music.youtube.com/';
  }, [youtubeVideoIds, tracks]);

  const handleConnectOAuth = async (provider: 'youtube' | 'spotify') => {
    setSyncError('');
    try {
      const resp = await fetch(`/api/oauth/${provider}/url`);
      const data = await resp.json();
      if (!resp.ok || !data.url) {
        throw new Error(data.error || '인증 URL을 가져올 수 없습니다.');
      }
      const popup = window.open(data.url, 'oauth_popup', 'width=560,height=680');
      if (!popup) {
        setSyncError('브라우저 팝업 차단을 해제한 뒤 다시 시도해 주세요.');
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : '계정 연결에 실패했습니다.');
    }
  };

  const handleExportToPlatformAPI = useCallback(
    async (provider: 'youtube' | 'spotify') => {
      if (!playlist) return;
      setSyncing(true);
      setSyncError('');
      setSyncResult(null);
      try {
        const resp = await fetch(`/api/export/${provider}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'SONA-Vault',
          },
          body: JSON.stringify({
            name: playlist.name,
            description: playlist.description,
            coverUrl: playlist.coverUrl,
            tracks: tracks.map((t) => ({
              title: t.title,
              artist: t.artist,
              videoId: t.videoId,
              spotifyTrackId: t.spotifyTrackId,
            })),
          }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data.error || '플레이리스트 내보내기에 실패했습니다.');
        }
        setSyncResult({
          url: data.url,
          appUri: data.appUri,
          count: data.addedCount,
          unmatchedTitles: Array.isArray(data.unmatchedTitles) ? data.unmatchedTitles : [],
        });
        onRecordSync(playlist.id, provider, data.url);
      } catch (err) {
        setSyncError(err instanceof Error ? err.message : '내보내기 중 오류가 발생했습니다.');
      } finally {
        setSyncing(false);
      }
    },
    [playlist, tracks, onRecordSync],
  );

  useEffect(() => {
    if (!isOpen || !pendingAutoExport || !playlist || syncing) return;
    if (pendingAutoExport === 'spotify' && oauthStatus?.spotifyConnected) {
      setPendingAutoExport(null);
      void handleExportToPlatformAPI('spotify');
    } else if (pendingAutoExport === 'youtube' && oauthStatus?.youtubeConnected) {
      setPendingAutoExport(null);
      void handleExportToPlatformAPI('youtube');
    }
  }, [isOpen, pendingAutoExport, oauthStatus, playlist, syncing, handleExportToPlatformAPI]);

  if (!isOpen || !playlist) return null;

  const safeCopyText = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall back to execCommand when iframe blocks Clipboard API
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopyTracklist = async (plainBatchOnly = false) => {
    if (!playlist) return;
    const lines = tracks
      .map((t, i) => (plainBatchOnly ? `${t.title} - ${t.artist}` : `${i + 1}. ${t.title} - ${t.artist}`))
      .join('\n');
    const ok = await safeCopyText(plainBatchOnly ? lines : `${playlist.name}\n\n${lines}`);
    if (ok) {
      setCopiedText(true);
      window.setTimeout(() => setCopiedText(false), 2000);
    } else {
      setSyncError('클립보드 복사가 차단되었습니다. 브라우저 권한을 확인해 주세요.');
    }
  };

  const handleDownloadM3U = () => {
    if (!playlist) return;
    const m3u = [
      '#EXTM3U',
      `#PLAYLIST:${playlist.name}`,
      ...tracks.map((t) => `#EXTINF:${Math.round(t.durationSec)},${t.artist} - ${t.title}\n${t.sourceUrl}`),
    ].join('\n');
    const blob = new Blob([m3u], {type: 'audio/x-mpegurl;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${playlist.name.replace(/[^\w가-힣\s-]/g, '_')}.m3u8`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="platform-export-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl bg-white dark:bg-[#12151A] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-zinc-200 dark:border-zinc-800">
          <div>
            <h2 id="platform-export-title" className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              플레이리스트 플랫폼 연동 및 보내기
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              "{playlist.name}" ({tracks.length}곡)을 보낼 플랫폼을 선택하세요
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="p-2 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 min-w-[40px] min-h-[40px] flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Platform Choice Cards */}
          <div className="grid grid-cols-3 gap-3">
            {[
              {id: 'youtube' as const, name: 'YouTube / Music', sub: '계정 연동 · 즉시 큐 재생'},
              {id: 'spotify' as const, name: 'Spotify', sub: '앱에 플레이리스트 생성'},
              {id: 'melon' as const, name: 'Melon (멜론)', sub: '일괄 복사 · M3U8'},
            ].map((p) => {
              const active = selectedPlatform === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setSelectedPlatform(p.id);
                    setSyncError('');
                    setSyncResult(null);
                  }}
                  className={`p-3.5 rounded-xl border text-left transition-all ${
                    active
                      ? 'border-[var(--brand-accent)] bg-[var(--brand-accent-soft)]'
                      : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#0B0D10] hover:border-zinc-300 dark:hover:border-zinc-700'
                  }`}
                >
                  <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{p.name}</p>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">{p.sub}</p>
                </button>
              );
            })}
          </div>

          {syncError && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
              {syncError}
            </div>
          )}

          {syncResult && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  "{playlist.name}" 플레이리스트가 생성되었습니다 ({syncResult.count}곡 자동 추가).
                </span>
                <div className="flex items-center gap-2.5 shrink-0">
                  {syncResult.appUri && (
                    <a
                      href={syncResult.appUri}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                    >
                      Spotify 앱에서 열기 <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  <a
                    href={syncResult.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-semibold underline"
                  >
                    웹에서 열기 <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
              {syncResult.unmatchedTitles && syncResult.unmatchedTitles.length > 0 && (
                <p className="text-xs opacity-85">
                  Spotify 카탈로그 미매칭 곡 ({syncResult.unmatchedTitles.length}곡):{' '}
                  {syncResult.unmatchedTitles.slice(0, 4).join(', ')}
                  {syncResult.unmatchedTitles.length > 4 ? ' 외' : ''}
                </p>
              )}
            </div>
          )}

          {/* Selected Platform Panel */}
          {selectedPlatform === 'youtube' && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#0B0D10] p-5 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    YouTube / YouTube Music 연동
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                    연결된 YouTube 계정에 비공개 플레이리스트로 바로 생성하거나, 별도 설정 없이 즉시 연속 재생 큐를 열 수 있습니다.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2.5">
                {oauthStatus?.youtubeConnected ? (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={() => handleExportToPlatformAPI('youtube')}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] disabled:opacity-50 min-h-[42px]"
                  >
                    {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    내 YouTube 계정에 플레이리스트 생성
                  </button>
                ) : oauthStatus?.youtubeConfigured ? (
                  <button
                    type="button"
                    onClick={() => handleConnectOAuth('youtube')}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 min-h-[42px]"
                  >
                    <Link2 className="w-4 h-4" />
                    Google / YouTube 계정 연결
                  </button>
                ) : (
                  <span className="text-xs text-zinc-500 dark:text-zinc-400 py-2">
                    계정 직접 저장(OAuth)을 사용하려면 설정에서 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET을 등록하세요.
                  </span>
                )}

                <a
                  href={youtubeInstantQueueUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => onRecordSync(playlist.id, 'youtube', youtubeInstantQueueUrl)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[42px]"
                >
                  <Radio className="w-4 h-4 text-[var(--brand-accent)]" />
                  YouTube에서 즉시 연속 재생 ({youtubeVideoIds.length > 0 ? `${youtubeVideoIds.length}곡 큐` : '검색'})
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          )}

          {selectedPlatform === 'spotify' && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#0B0D10] p-5 space-y-4">
              <div className="flex items-center gap-3.5">
                <img
                  src={
                    isSafeDisplayUrl(playlist.coverUrl) || playlist.coverUrl.startsWith('/assets/') || playlist.coverUrl.startsWith('data:')
                      ? playlist.coverUrl
                      : pickStudioCover(playlist.name)
                  }
                  alt={playlist.name}
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    if (e.currentTarget.dataset.fallbackApplied) return;
                    e.currentTarget.dataset.fallbackApplied = '1';
                    e.currentTarget.src = pickStudioCover(playlist.name);
                  }}
                  className="w-14 h-14 rounded-xl object-cover shrink-0 border border-zinc-200 dark:border-zinc-800"
                />
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                    "{playlist.name}" → Spotify 앱 플레이리스트 한 번에 만들기
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                    곡을 따로 고를 필요 없이 전체 {tracks.length}곡을 자동 매칭해 Spotify 앱 내 내 라이브러리에 새 플레이리스트로 바로 생성합니다.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2.5">
                {oauthStatus?.spotifyConnected ? (
                  <button
                    type="button"
                    disabled={syncing || tracks.length === 0}
                    onClick={() => handleExportToPlatformAPI('spotify')}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 min-h-[44px]"
                  >
                    {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                    {syncing
                      ? `Spotify에 ${tracks.length}곡 플레이리스트 생성 중...`
                      : `Spotify 앱에 플레이리스트 한 번에 만들기 (${tracks.length}곡)`}
                  </button>
                ) : oauthStatus?.spotifyConfigured ? (
                  <button
                    type="button"
                    disabled={syncing || tracks.length === 0}
                    onClick={() => handleConnectOAuth('spotify')}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 min-h-[44px]"
                  >
                    <Link2 className="w-4 h-4" />
                    Spotify 연결 후 한 번에 플레이리스트 만들기 ({tracks.length}곡)
                  </button>
                ) : (
                  <div className="w-full space-y-3">
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-3.5 space-y-2 text-xs">
                      <p className="font-semibold text-zinc-800 dark:text-zinc-200">
                        Spotify 앱 직접 생성 연결 설정이 필요합니다
                      </p>
                      <p className="text-zinc-500 dark:text-zinc-400 leading-relaxed">
                        환경 변수에 <span className="font-mono">SPOTIFY_CLIENT_ID</span>를 등록하고 Spotify Developer 앱의 Redirect URI에 아래 주소를 추가하면 버튼 한 번으로 Spotify 앱 안에 플레이리스트가 자동 생성됩니다.
                      </p>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 truncate">
                          {`${oauthStatus?.appUrl || (typeof window !== 'undefined' ? window.location.origin : '')}/api/oauth/spotify/callback`}
                        </code>
                        <button
                          type="button"
                          onClick={async () => {
                            const uri = `${oauthStatus?.appUrl || window.location.origin}/api/oauth/spotify/callback`;
                            const ok = await safeCopyText(uri);
                            if (ok) {
                              setCopiedRedirectUri(true);
                              window.setTimeout(() => setCopiedRedirectUri(false), 2000);
                            } else {
                              setSyncError('클립보드 복사가 차단되었습니다. 주소를 직접 선택해 복사해 주세요.');
                            }
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
                        >
                          {copiedRedirectUri ? '복사됨' : 'URI 복사'}
                        </button>
                      </div>
                    </div>

                    <div className="pt-1 space-y-2">
                      <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        또는 지금 바로 전체 {tracks.length}곡을 한 번에 Spotify 플레이리스트로 옮기기:
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            void handleCopyTracklist(true);
                            onRecordSync(playlist.id, 'spotify', 'https://open.spotify.com/');
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 min-h-[38px]"
                        >
                          {copiedText ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedText ? `전체 ${tracks.length}곡 복사 완료` : `전체 ${tracks.length}곡 한 번에 복사`}
                        </button>
                        <a
                          href="https://www.tunemymusic.com/ko/transfer/"
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            void handleCopyTracklist(true);
                            onRecordSync(playlist.id, 'spotify', 'https://www.tunemymusic.com/ko/transfer/');
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 min-h-[38px]"
                        >
                          일괄 붙여넣기로 Spotify 플리 생성
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={handleDownloadM3U}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 min-h-[38px]"
                        >
                          <Download className="w-3.5 h-3.5" />
                          M3U8 파일 저장
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {selectedPlatform === 'melon' && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#0B0D10] p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Melon (멜론) 연동 및 바로듣기
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                  멜론은 외부 앱의 플레이리스트 직접 쓰기 API를 제공하지 않아, 곡별 멜론 바로찾기 링크와 플레이리스트 목록 복사/M3U8 내보내기를 지원합니다.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void handleCopyTracklist();
                    onRecordSync(playlist.id, 'melon', 'https://www.melon.com/');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 min-h-[38px]"
                >
                  {copiedText ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedText ? '트랙 리스트 복사됨' : '멜론용 곡 리스트 복사'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadM3U}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 min-h-[38px]"
                >
                  <Download className="w-3.5 h-3.5" />
                  M3U8 파일 저장
                </button>
              </div>

              <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-1.5 max-h-44 overflow-y-auto">
                {tracks.map((t) => {
                  const melonUrl =
                    t.platform === 'melon' && t.sourceUrl.startsWith('http')
                      ? t.sourceUrl
                      : `https://www.melon.com/search/total/index.htm?q=${encodeURIComponent(
                          `${t.title} ${t.artist}`,
                        )}`;
                  return (
                    <a
                      key={t.id}
                      href={melonUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between text-xs py-1.5 px-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-900 text-zinc-700 dark:text-zinc-300"
                    >
                      <span className="truncate">
                        {t.title} — {t.artist}
                      </span>
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 shrink-0 ml-2">
                        멜론에서 열기 <ExternalLink className="w-3 h-3" />
                      </span>
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* Offline Bundle Download */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-3">
              <Music2 className="w-5 h-5 text-[var(--brand-accent)] shrink-0" />
              <div>
                <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  오프라인 MP3 일괄 저장
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  플레이리스트에 포함된 암호화 MP3 곡들을 기기 폴더에 직접 다운로드합니다
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onDownloadOfflinePlaylistBundle(playlist, tracks)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Download className="w-3.5 h-3.5" />
              전체 MP3 다운로드
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
