import {
  Check,
  Disc3,
  ExternalLink,
  FileAudio,
  Link2,
  Loader2,
  Pause,
  Play,
  Plus,
  Search,
  Upload,
} from 'lucide-react';
import React, {useEffect, useRef, useState} from 'react';
import type {ResolvedLinkResult, SearchCandidate, TrackMetadata} from '../types';
import {
  formatDuration,
  getPlatformLabel,
  isSafeDisplayUrl,
  pickStudioCover,
} from '../utils/format';

interface AddMediaStudioProps {
  onAddTrackFromExtract: (payload: {
    title: string;
    artist: string;
    album: string;
    platform: TrackMetadata['platform'];
    sourceUrl: string;
    artworkUrl: string;
    durationSec: number;
    videoId?: string;
    spotifyTrackId?: string;
    directStreamUrl?: string;
    previewUrl?: string;
  }) => Promise<TrackMetadata>;
  onAddTrackFromFile: (file: File, title?: string, artist?: string) => Promise<TrackMetadata>;
  onAfterAdd?: (track: TrackMetadata) => void;
  existingSourceUrls: Set<string>;
  initialMode?: 'link' | 'search' | 'file';
  onModeChange?: (mode: 'link' | 'search' | 'file') => void;
}

const QUICK_SEARCH_TOPICS = ['뉴진스', '아이유', 'Day6', 'Lo-fi Chill', 'City Pop'];

export const AddMediaStudio: React.FC<AddMediaStudioProps> = ({
  onAddTrackFromExtract,
  onAddTrackFromFile,
  onAfterAdd,
  existingSourceUrls,
  initialMode = 'link',
  onModeChange,
}) => {
  const [mode, setMode] = useState<'link' | 'search' | 'file'>(initialMode);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMode(initialMode);
    if (initialMode === 'search') {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [initialMode]);

  const selectMode = (nextMode: 'link' | 'search' | 'file') => {
    setMode(nextMode);
    onModeChange?.(nextMode);
    if (nextMode === 'search') {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  };

  // Link resolution state
  const [linkInput, setLinkInput] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolved, setResolved] = useState<ResolvedLinkResult | null>(null);
  const [linkError, setLinkError] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchCandidate[]>([]);
  const [searchPlatformFilter, setSearchPlatformFilter] = useState<
    'all' | 'youtube_music' | 'youtube' | 'melon' | 'catalog_search'
  >('all');
  const [searchError, setSearchError] = useState('');
  const [savingCandidateId, setSavingCandidateId] = useState<string | null>(null);
  const [previewPlayingId, setPreviewPlayingId] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Local video/audio transcode state
  const [uploadingFile, setUploadingFile] = useState(false);
  const [fileError, setFileError] = useState('');
  const [customFileTitle, setCustomFileTitle] = useState('');
  const [customFileArtist, setCustomFileArtist] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const stopPreviewAudio = () => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.src = '';
    }
    setPreviewPlayingId(null);
  };

  useEffect(() => {
    return () => {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current.src = '';
      }
    };
  }, []);

  const handleResolveLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim()) return;
    setLinkError('');
    setResolved(null);
    setResolving(true);
    setStatusBanner(null);

    try {
      const resp = await fetch('/api/resolve-link', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({url: linkInput.trim()}),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || '링크를 해석할 수 없습니다.');
      }
      setResolved(data as ResolvedLinkResult);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : '링크 확인 중 오류가 발생했습니다.');
    } finally {
      setResolving(false);
    }
  };

  const handleSaveResolvedLink = async () => {
    if (!resolved) return;
    setSavingLink(true);
    setLinkError('');
    try {
      const created = await onAddTrackFromExtract({
        title: resolved.title,
        artist: resolved.artist,
        album: resolved.album,
        platform: resolved.platform,
        sourceUrl: resolved.sourceUrl,
        artworkUrl: resolved.artworkUrl || pickStudioCover(resolved.title),
        durationSec: resolved.durationSec,
        videoId: resolved.videoId,
        spotifyTrackId: resolved.spotifyTrackId,
        directStreamUrl: resolved.directStreamUrl,
        previewUrl: resolved.previewUrl,
      });
      setStatusBanner(`"${created.title}" MP3 변환 및 암호화 오프라인 저장이 완료되었습니다.`);
      setLinkInput('');
      setResolved(null);
      onAfterAdd?.(created);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'MP3 저장 중 오류가 발생했습니다.');
    } finally {
      setSavingLink(false);
    }
  };

  const runSearch = async (queryText: string) => {
    const q = queryText.trim();
    if (!q) return;
    stopPreviewAudio();
    setSearchPlatformFilter('all');
    setSearching(true);
    setSearchError('');
    setStatusBanner(null);

    try {
      const resp = await fetch(`/api/search-music?q=${encodeURIComponent(q)}`);
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || '검색에 실패했습니다.');
      }
      setSearchResults((data.items || []) as SearchCandidate[]);
      if (!data.items?.length) {
        setSearchError('일치하는 곡을 찾지 못했습니다. 다른 키워드나 아티스트명으로 검색해 보세요.');
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : '검색 중 오류가 발생했습니다.');
    } finally {
      setSearching(false);
    }
  };

  const toggleSearchPreview = (candidate: SearchCandidate) => {
    if (!candidate.previewUrl) return;
    if (previewPlayingId === candidate.id) {
      stopPreviewAudio();
      return;
    }
    stopPreviewAudio();
    const audio = new Audio(candidate.previewUrl);
    audio.onended = () => setPreviewPlayingId(null);
    audio.onerror = () => setPreviewPlayingId(null);
    previewAudioRef.current = audio;
    setPreviewPlayingId(candidate.id);
    void audio.play().catch(() => {
      setPreviewPlayingId(null);
    });
  };

  const handleSaveCandidate = async (candidate: SearchCandidate) => {
    setSavingCandidateId(candidate.id);
    setSearchError('');
    try {
      const created = await onAddTrackFromExtract({
        title: candidate.title,
        artist: candidate.artist,
        album: candidate.album,
        platform: candidate.platform || 'catalog_search',
        sourceUrl: candidate.externalUrl || candidate.previewUrl || `search://${candidate.id}`,
        artworkUrl: candidate.artworkUrl || pickStudioCover(candidate.title),
        durationSec: candidate.durationSec,
        videoId: candidate.videoId,
        directStreamUrl: candidate.directStreamUrl,
        previewUrl: candidate.previewUrl,
      });
      setStatusBanner(`"${created.title}" (${candidate.sourceLabel}) MP3 추출 및 오프라인 보관함 저장 완료.`);
      onAfterAdd?.(created);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : '곡 저장 중 오류가 발생했습니다.');
    } finally {
      setSavingCandidateId(null);
    }
  };

  const handleFileUpload = async (file: File) => {
    setUploadingFile(true);
    setFileError('');
    setStatusBanner(null);
    try {
      const created = await onAddTrackFromFile(
        file,
        customFileTitle.trim() || undefined,
        customFileArtist.trim() || undefined,
      );
      setStatusBanner(`"${created.title}" 파일이 320kbps 최고음질 MP3로 변환되어 안전하게 보관되었습니다.`);
      setCustomFileTitle('');
      setCustomFileArtist('');
      onAfterAdd?.(created);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : '파일 변환 중 오류가 발생했습니다.');
    } finally {
      setUploadingFile(false);
    }
  };

  return (
    <section className="rounded-2xl border border-zinc-200 dark:border-zinc-800/90 bg-white dark:bg-[#12151A] p-5 md:p-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-5 border-b border-zinc-200 dark:border-zinc-800/80">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            링크 추출 및 음악 검색 추가
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            YouTube · YouTube Music · Melon · Spotify · 영상 링크 또는 검색으로 MP3 변환 후 오프라인 암호화 저장
          </p>
        </div>

        {/* Segmented mode switcher */}
        <div
          role="tablist"
          aria-label="음악 추가 방식"
          className="inline-flex items-center p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 self-start"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'link'}
            onClick={() => selectMode('link')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              mode === 'link'
                ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            링크로 추가
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'search'}
            onClick={() => selectMode('search')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              mode === 'search'
                ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            검색해서 추가
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'file'}
            onClick={() => selectMode('file')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              mode === 'file'
                ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-sm'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            영상/파일 변환
          </button>
        </div>
      </div>

      {statusBanner && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          <Check className="w-4 h-4 shrink-0" />
          <span>{statusBanner}</span>
        </div>
      )}

      {/* Mode 1: Link Extraction */}
      {mode === 'link' && (
        <div className="mt-5 space-y-4">
          <form onSubmit={handleResolveLink} className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Link2 className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="url"
                value={linkInput}
                onChange={(e) => setLinkInput(e.target.value)}
                placeholder="https://youtube.com/... 또는 music.youtube.com, spotify, melon, 영상(.mp4) 링크 입력"
                className="w-full pl-10 pr-4 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-[var(--brand-accent)] min-h-[44px]"
              />
            </div>
            <button
              type="submit"
              disabled={resolving || !linkInput.trim()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[44px]"
            >
              {resolving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Disc3 className="w-4 h-4" />}
              {resolving ? '링크 분석 중' : '링크 불러오기'}
            </button>
          </form>

          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            지원 플랫폼: YouTube · YouTube Music · Spotify · Melon · SoundCloud · Vimeo · 직접 MP4/WebM/MP3 주소
          </p>

          {linkError && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
              {linkError}
            </div>
          )}

          {resolved && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800">
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-16 h-16 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-800 shrink-0">
                  {isSafeDisplayUrl(resolved.artworkUrl) ? (
                    <img
                      src={resolved.artworkUrl}
                      alt={resolved.title}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        if (e.currentTarget.dataset.fallbackApplied) return;
                        e.currentTarget.dataset.fallbackApplied = '1';
                        e.currentTarget.src = pickStudioCover(resolved.title);
                      }}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <img
                      src={pickStudioCover(resolved.title)}
                      alt={resolved.title}
                      className="w-full h-full object-cover"
                    />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                    {resolved.title}
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 truncate">
                    {resolved.artist} · {getPlatformLabel(resolved.platform)} ·{' '}
                    <span className="font-mono">{formatDuration(resolved.durationSec)}</span>
                  </p>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    {resolved.directStreamUrl
                      ? '원본 미디어 스트림 확인됨 (320kbps 최고음질 MP3 추출)'
                      : resolved.previewUrl
                        ? '카탈로그 오디오 스트림 매칭됨 (MP3 변환 저장)'
                        : '메타데이터 확인됨 (오프라인 스튜디오 MP3 생성 · 로컬 파일 교체 지원)'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={savingLink}
                onClick={handleSaveResolvedLink}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 disabled:opacity-50 transition-opacity whitespace-nowrap shrink-0 min-h-[44px]"
              >
                {savingLink ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                {savingLink ? 'MP3 변환 저장 중' : 'MP3 변환 및 보관함 추가'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Mode 2: Music Search */}
      {mode === 'search' && (
        <div className="mt-5 space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(searchQuery);
            }}
            className="flex flex-col sm:flex-row gap-3"
          >
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="곡 제목, 아티스트명, 앨범명으로 검색 (예: 아이유 밤편지, NewJeans Supernatural)"
                className="w-full pl-10 pr-4 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-[var(--brand-accent)] min-h-[44px]"
              />
            </div>
            <button
              type="submit"
              disabled={searching || !searchQuery.trim()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[44px]"
            >
              {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              {searching ? '검색 중' : '음악 검색'}
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-zinc-500 dark:text-zinc-400">빠른 검색:</span>
            {QUICK_SEARCH_TOPICS.map((topic) => (
              <button
                key={topic}
                type="button"
                onClick={() => {
                  setSearchQuery(topic);
                  void runSearch(topic);
                }}
                className="px-2.5 py-1 rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:border-[var(--brand-accent)] hover:text-[var(--brand-accent)] transition-colors"
              >
                {topic}
              </button>
            ))}
          </div>

          {searchError && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
              {searchError}
            </div>
          )}

          {searchResults.length > 0 && (
            <div className="space-y-3">
              {/* Multi-platform unified result filter tabs */}
              <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
                {[
                  {id: 'all' as const, label: `전체 통합 (${searchResults.length})`},
                  {
                    id: 'youtube_music' as const,
                    label: `YouTube Music (${searchResults.filter((r) => r.platform === 'youtube_music').length})`,
                  },
                  {
                    id: 'youtube' as const,
                    label: `YouTube (${searchResults.filter((r) => r.platform === 'youtube').length})`,
                  },
                  {
                    id: 'melon' as const,
                    label: `Melon (${searchResults.filter((r) => r.platform === 'melon').length})`,
                  },
                  {
                    id: 'catalog_search' as const,
                    label: `음원 스트림 (${searchResults.filter((r) => r.platform === 'catalog_search').length})`,
                  },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSearchPlatformFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      searchPlatformFilter === tab.id
                        ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium shadow-sm'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80 rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden bg-zinc-50/50 dark:bg-[#0B0D10]">
                {searchResults
                  .filter(
                    (item) =>
                      searchPlatformFilter === 'all' || item.platform === searchPlatformFilter,
                  )
                  .map((item) => {
                    const isAlreadySaved = existingSourceUrls.has(
                      item.externalUrl || item.previewUrl || `search://${item.id}`,
                    );
                    const isSaving = savingCandidateId === item.id;
                    const isPreviewing = previewPlayingId === item.id;

                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-zinc-100/70 dark:hover:bg-zinc-900/60 transition-colors"
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <button
                            type="button"
                            onClick={() => toggleSearchPreview(item)}
                            disabled={!item.previewUrl}
                            aria-label={`${item.title} 미리듣기`}
                            className="relative w-11 h-11 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-800 shrink-0 group flex items-center justify-center"
                          >
                            <img
                              src={
                                isSafeDisplayUrl(item.artworkUrl)
                                  ? item.artworkUrl
                                  : pickStudioCover(item.title)
                              }
                              alt={item.title}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                if (e.currentTarget.dataset.fallbackApplied) return;
                                e.currentTarget.dataset.fallbackApplied = '1';
                                e.currentTarget.src = pickStudioCover(item.title);
                              }}
                              className="w-full h-full object-cover"
                            />
                            {item.previewUrl && (
                              <span
                                className={`absolute inset-0 flex items-center justify-center bg-black/45 text-white transition-opacity ${
                                  isPreviewing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                                }`}
                              >
                                {isPreviewing ? (
                                  <Pause className="w-4 h-4" />
                                ) : (
                                  <Play className="w-4 h-4" />
                                )}
                              </span>
                            )}
                          </button>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                              {item.title}
                            </p>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                              {item.artist} · {item.sourceLabel} · {item.album} ·{' '}
                              <span className="font-mono">{formatDuration(item.durationSec)}</span>
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isSafeDisplayUrl(item.externalUrl) && (
                            <a
                              href={item.externalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`${item.sourceLabel}에서 원본 보기`}
                              aria-label={`${item.title} 원본 링크 열기`}
                              className="p-2 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 min-w-[36px] min-h-[36px] flex items-center justify-center"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}

                          <button
                            type="button"
                            disabled={isSaving || isAlreadySaved}
                            onClick={() => handleSaveCandidate(item)}
                            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                              isAlreadySaved
                                ? 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 cursor-default'
                                : 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90'
                            }`}
                          >
                            {isSaving ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : isAlreadySaved ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Plus className="w-3.5 h-3.5" />
                            )}
                            {isSaving ? '변환 중' : isAlreadySaved ? '보관됨' : 'MP3 저장'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Mode 3: Local Video/Audio File to MP3 Transcoder */}
      {mode === 'file' && (
        <div className="mt-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={customFileTitle}
              onChange={(e) => setCustomFileTitle(e.target.value)}
              placeholder="곡 제목 (비워두면 파일명 사용)"
              className="px-3.5 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-[var(--brand-accent)] min-h-[44px]"
            />
            <input
              type="text"
              value={customFileArtist}
              onChange={(e) => setCustomFileArtist(e.target.value)}
              placeholder="아티스트 (선택)"
              className="px-3.5 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:border-[var(--brand-accent)] min-h-[44px]"
            />
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,audio/*,.mp4,.mov,.webm,.mkv,.m4a,.wav,.mp3,.ogg"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFileUpload(file);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            disabled={uploadingFile}
            onClick={() => fileInputRef.current?.click()}
            className="w-full py-8 px-4 rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-[#0B0D10] hover:border-[var(--brand-accent)] transition-colors flex flex-col items-center justify-center gap-2 text-center"
          >
            {uploadingFile ? (
              <Loader2 className="w-6 h-6 text-[var(--brand-accent)] animate-spin" />
            ) : (
              <FileAudio className="w-6 h-6 text-zinc-400" />
            )}
            <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
              {uploadingFile
                ? 'FFmpeg로 320kbps 최고음질 MP3 추출 및 암호화 중...'
                : '영상(MP4, MOV, WebM) 또는 오디오 파일 선택하여 MP3 추출'}
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              최대 80MB · 오디오 트랙을 320kbps · 48kHz 최고음질 MP3로 변환 후 암호화 저장
            </span>
          </button>

          {fileError && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
              {fileError}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
