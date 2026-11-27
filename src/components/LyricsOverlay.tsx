import {
  ChevronDown,
  Crosshair,
  ListMusic,
  Loader2,
  Mic2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {TrackLyrics, TrackMetadata} from '../types';
import {
  formatDuration,
  getPlatformLabel,
  isSafeDisplayUrl,
  pickStudioCover,
} from '../utils/format';
import {hexToRgba, isLightColor} from '../utils/themeColor';
import {PlaybackSpeedControl} from './PlaybackSpeedControl';

export interface LyricCandidateOption extends TrackLyrics {
  id: string;
  duration?: number;
}

export interface LyricLoopRange {
  trackId: string;
  startIdx: number;
  endIdx: number;
  startSec: number;
  endSec: number;
}

interface LyricsOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  track: TrackMetadata | null;
  themeMode: 'dark' | 'light';
  customBgColor: string | null;
  playlistName?: string | null;
  queueTracks: TrackMetadata[];
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  repeat: boolean;
  volume: number;
  playbackRate: number;
  lyrics: TrackLyrics | null;
  candidates: LyricCandidateOption[];
  loading: boolean;
  error: string;
  lyricLoop: LyricLoopRange | null;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onSeekAndPlay: (time: number) => void;
  onToggleShuffle: () => void;
  onToggleRepeat: () => void;
  onVolumeChange: (val: number) => void;
  onPlaybackRateChange: (val: number) => void;
  onPlayQueueTrack: (trackId: string) => void;
  onSearchLyrics: (customQuery: string) => void;
  onSelectCandidate: (candidate: LyricCandidateOption) => void;
  onSetLyricLoop: (loop: LyricLoopRange) => void;
  onClearLyricLoop: () => void;
  onUpdateLyricSync: (trackId: string, syncOffsetSec: number, syncScale: number) => void;
}

export const LyricsOverlay: React.FC<LyricsOverlayProps> = ({
  isOpen,
  onClose,
  track,
  themeMode,
  customBgColor,
  playlistName,
  queueTracks,
  isPlaying,
  currentTime,
  duration,
  shuffle,
  repeat,
  volume,
  playbackRate,
  lyrics,
  candidates,
  loading,
  error,
  lyricLoop,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onSeekAndPlay,
  onToggleShuffle,
  onToggleRepeat,
  onVolumeChange,
  onPlaybackRateChange,
  onPlayQueueTrack,
  onSearchLyrics,
  onSelectCandidate,
  onSetLyricLoop,
  onClearLyricLoop,
  onUpdateLyricSync,
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [syncPanelOpen, setSyncPanelOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [syncOffsetSec, setSyncOffsetSec] = useState(() => lyrics?.syncOffsetSec ?? 0);
  const [syncScale, setSyncScale] = useState(() => lyrics?.syncScale ?? 1);
  const [syncPickMode, setSyncPickMode] = useState(false);
  const [userScrolling, setUserScrolling] = useState(false);

  // A-B Lyric Section Loop Controls
  const [loopPanelOpen, setLoopPanelOpen] = useState(false);
  const [pickingTarget, setPickingTarget] = useState<'start' | 'end' | null>(null);
  const [pendingStartIdx, setPendingStartIdx] = useState<number | null>(null);
  const [pendingEndIdx, setPendingEndIdx] = useState<number | null>(null);

  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollResumeTimerRef = useRef<number | null>(null);
  const pinnedSeekRef = useRef<{
    index: number;
    targetTime: number;
    expiresAtMs: number;
  } | null>(null);
  const [pinnedSeekTick, setPinnedSeekTick] = useState(0);

  // Restore saved per-track sync calibration and reset transient loop UI when track switches
  useEffect(() => {
    setSyncOffsetSec(track?.lyrics?.syncOffsetSec ?? 0);
    setSyncScale(track?.lyrics?.syncScale ?? 1);
    setSyncPickMode(false);
    setUserScrolling(false);
    setSyncPanelOpen(false);
    setLoopPanelOpen(false);
    setPickingTarget(null);
    setPendingStartIdx(null);
    setPendingEndIdx(null);
    pinnedSeekRef.current = null;
    setSearchQuery(track ? `${track.artist} ${track.title}`.trim() : '');
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [track?.id]);

  // Keep sync values aligned when switching lyric candidate
  useEffect(() => {
    setSyncOffsetSec(lyrics?.syncOffsetSec ?? 0);
    setSyncScale(lyrics?.syncScale ?? 1);
  }, [lyrics?.fetchedAt, lyrics?.syncOffsetSec, lyrics?.syncScale]);

  // Keep local pending markers aligned if loop is cleared externally
  useEffect(() => {
    if (!lyricLoop && pendingStartIdx !== null && pendingEndIdx !== null && pickingTarget === null) {
      setPendingStartIdx(null);
      setPendingEndIdx(null);
    }
  }, [lyricLoop, pendingStartIdx, pendingEndIdx, pickingTarget]);

  // Escape to close, Space to toggle playback
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.code === 'Space' && !isInput) {
        e.preventDefault();
        onTogglePlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose, onTogglePlay]);

  useEffect(() => {
    return () => {
      if (scrollResumeTimerRef.current) {
        window.clearTimeout(scrollResumeTimerRef.current);
      }
    };
  }, []);

  const safeSyncScale = Math.min(1.45, Math.max(0.65, syncScale || 1));
  const adjustedTime = currentTime * safeSyncScale + syncOffsetSec;

  const activeLineIndex = useMemo(() => {
    if (!lyrics?.synced || lyrics.lines.length === 0) return -1;
    const pinned = pinnedSeekRef.current;
    if (
      pinned &&
      performance.now() < pinned.expiresAtMs &&
      Math.abs(currentTime - pinned.targetTime) < 0.25 &&
      pinned.index >= 0 &&
      pinned.index < lyrics.lines.length
    ) {
      return pinned.index;
    }
    // Scale minimal lookahead cleanly with playbackRate so slow speeds never jump early
    // and fast speeds remain responsive under 60fps updates
    const syncLeadSec = Math.min(0.06, 0.025 * Math.max(0.25, playbackRate));
    let active = -1;
    for (let i = 0; i < lyrics.lines.length; i++) {
      if (lyrics.lines[i].timeSec <= adjustedTime + syncLeadSec) {
        active = i;
      } else {
        break;
      }
    }
    return active;
  }, [lyrics, adjustedTime, playbackRate, currentTime, pinnedSeekTick]);

  // Smooth auto-center active lyric line (uses instant scroll at >1.5x so scroll never falls behind)
  useEffect(() => {
    if (!isOpen || !lyrics?.synced || activeLineIndex < 0 || userScrolling || syncPickMode) return;
    const el = lineRefs.current[activeLineIndex];
    if (el) {
      el.scrollIntoView({
        behavior: playbackRate > 1.5 ? 'auto' : 'smooth',
        block: 'center',
      });
    }
  }, [isOpen, activeLineIndex, lyrics?.synced, userScrolling, syncPickMode, playbackRate]);

  const upcomingTracks = useMemo(() => {
    if (!track || queueTracks.length <= 1) return [];
    const idx = queueTracks.findIndex((t) => t.id === track.id);
    if (idx < 0) return queueTracks.slice(0, 3);
    const ordered: TrackMetadata[] = [];
    for (let offset = 1; offset <= Math.min(3, queueTracks.length - 1); offset++) {
      ordered.push(queueTracks[(idx + offset) % queueTracks.length]);
    }
    return ordered;
  }, [queueTracks, track]);

  if (!isOpen || !track) return null;

  // Adaptive theme calculation (supports Dark mode, Light mode, and User Custom Background)
  const resolvedCanvasHex = customBgColor || (themeMode === 'light' ? '#F6F7F9' : '#090B0E');
  const isLightSurface = customBgColor ? isLightColor(customBgColor) : themeMode === 'light';

  const borderLineClass = isLightSurface ? 'border-black/10' : 'border-white/10';
  const primaryTextClass = isLightSurface ? 'text-[#0B0D10]' : 'text-white';
  const secondaryTextClass = isLightSurface ? 'text-[#0B0D10]/70' : 'text-white/70';
  const mutedTextClass = isLightSurface ? 'text-[#0B0D10]/50' : 'text-white/50';
  const softBtnClass = isLightSurface
    ? 'bg-black/8 text-[#0B0D10] hover:bg-black/14'
    : 'bg-white/12 text-white hover:bg-white/20';
  const activeToggleBtnClass = isLightSurface
    ? 'bg-[#0B0D10] text-white'
    : 'bg-white text-zinc-900';
  const rangeTrackClass = isLightSurface ? 'bg-black/15' : 'bg-white/20';
  const drawerBgStyle = {
    backgroundColor: hexToRgba(resolvedCanvasHex, isLightSurface ? 0.85 : 0.72),
  };

  const coverSrc = isSafeDisplayUrl(track.artworkUrl)
    ? track.artworkUrl
    : pickStudioCover(track.title);
  const safeDuration = Math.max(duration || track.durationSec || 1, 1);

  const activeLoopForTrack =
    lyricLoop && lyricLoop.trackId === track.id ? lyricLoop : null;
  const effectiveStartIdx = activeLoopForTrack ? activeLoopForTrack.startIdx : pendingStartIdx;
  const effectiveEndIdx = activeLoopForTrack ? activeLoopForTrack.endIdx : pendingEndIdx;

  const computeLoopTimes = (startIdx: number, endIdx: number, offsetSec: number, scale = safeSyncScale) => {
    const lines = lyrics?.lines || [];
    const startLine = lines[startIdx];
    const endLine = lines[endIdx];
    const nextAfterEnd = lines[endIdx + 1];
    const startSec = Math.max(0, ((startLine?.timeSec ?? 0) - offsetSec) / scale);
    const rawEndSec = nextAfterEnd
      ? (nextAfterEnd.timeSec - offsetSec) / scale - 0.1
      : Math.max(((endLine?.timeSec ?? 0) - offsetSec) / scale + 4, safeDuration);
    const endSec = Math.max(startSec + 0.8, rawEndSec);
    return {startSec, endSec};
  };

  const applySyncCalibration = (nextOffsetRaw: number, nextScaleRaw: number) => {
    const nextOffset = Number(Math.min(120, Math.max(-120, nextOffsetRaw)).toFixed(2));
    const nextScale = Number(Math.min(1.45, Math.max(0.65, nextScaleRaw)).toFixed(3));
    setSyncOffsetSec(nextOffset);
    setSyncScale(nextScale);
    onUpdateLyricSync(track.id, nextOffset, nextScale);
    if (activeLoopForTrack && lyrics?.synced) {
      const {startSec, endSec} = computeLoopTimes(
        activeLoopForTrack.startIdx,
        activeLoopForTrack.endIdx,
        nextOffset,
        nextScale,
      );
      onSetLyricLoop({
        trackId: track.id,
        startIdx: activeLoopForTrack.startIdx,
        endIdx: activeLoopForTrack.endIdx,
        startSec,
        endSec,
      });
    }
  };

  const applySyncOffsetChange = (delta: number) => {
    applySyncCalibration(syncOffsetSec + delta, safeSyncScale);
  };

  const applySyncScaleChange = (delta: number) => {
    applySyncCalibration(syncOffsetSec, safeSyncScale + delta);
  };

  const handleManualScrollIntent = () => {
    if (!lyrics?.synced) return;
    setUserScrolling(true);
    if (scrollResumeTimerRef.current) {
      window.clearTimeout(scrollResumeTimerRef.current);
    }
    scrollResumeTimerRef.current = window.setTimeout(() => {
      setUserScrolling(false);
    }, 4000);
  };

  const handleSnapToCurrentLine = () => {
    setUserScrolling(false);
    if (activeLineIndex >= 0) {
      lineRefs.current[activeLineIndex]?.scrollIntoView({behavior: 'smooth', block: 'center'});
    }
  };

  const handleLyricLineClick = (index: number, lineTimeSec: number) => {
    if (!lyrics?.synced) return;

    if (syncPickMode) {
      const nextOffset = Number((lineTimeSec - currentTime * safeSyncScale).toFixed(2));
      applySyncCalibration(nextOffset, safeSyncScale);
      setSyncPickMode(false);
      setUserScrolling(false);
      return;
    }

    if (pickingTarget === 'start') {
      let nextStart = index;
      let nextEnd = effectiveEndIdx;
      if (nextEnd !== null && nextStart > nextEnd) {
        [nextStart, nextEnd] = [nextEnd, nextStart];
      }
      setPendingStartIdx(nextStart);
      setPendingEndIdx(nextEnd);
      setPickingTarget(null);

      if (nextEnd !== null) {
        const {startSec, endSec} = computeLoopTimes(nextStart, nextEnd, syncOffsetSec);
        onSetLyricLoop({
          trackId: track.id,
          startIdx: nextStart,
          endIdx: nextEnd,
          startSec,
          endSec,
        });
        setUserScrolling(false);
        onSeekAndPlay(startSec);
      }
      return;
    }

    if (pickingTarget === 'end') {
      let nextStart = effectiveStartIdx;
      let nextEnd = index;
      if (nextStart !== null && nextStart > nextEnd) {
        [nextStart, nextEnd] = [nextEnd, nextStart];
      }
      setPendingStartIdx(nextStart);
      setPendingEndIdx(nextEnd);
      setPickingTarget(null);

      if (nextStart !== null) {
        const {startSec, endSec} = computeLoopTimes(nextStart, nextEnd, syncOffsetSec);
        onSetLyricLoop({
          trackId: track.id,
          startIdx: nextStart,
          endIdx: nextEnd,
          startSec,
          endSec,
        });
        setUserScrolling(false);
        onSeekAndPlay(startSec);
      }
      return;
    }

    if (scrollResumeTimerRef.current) {
      window.clearTimeout(scrollResumeTimerRef.current);
      scrollResumeTimerRef.current = null;
    }
    setUserScrolling(false);

    const maxSeekSec = Math.max(0, safeDuration - 0.12);
    const rawTargetSec = (lineTimeSec - syncOffsetSec) / safeSyncScale;
    const nextLine = lyrics.lines[index + 1];
    const nextGapAudioSec =
      nextLine && nextLine.timeSec > lineTimeSec
        ? (nextLine.timeSec - lineTimeSec) / safeSyncScale
        : 1;
    const frameCushion = Math.min(0.025, Math.max(0, nextGapAudioSec * 0.2));
    const targetSec = Math.min(maxSeekSec, Math.max(0, rawTargetSec + frameCushion));

    pinnedSeekRef.current = {
      index,
      targetTime: targetSec,
      expiresAtMs: performance.now() + 450,
    };
    setPinnedSeekTick((t) => t + 1);
    onSeek(targetSec);
  };

  const handleStopLoop = () => {
    onClearLyricLoop();
    setPickingTarget(null);
    setPendingStartIdx(null);
    setPendingEndIdx(null);
    setLoopPanelOpen(false);
  };

  const ringOffsetClass = isLightSurface ? 'ring-offset-[#F6F7F9]' : 'ring-offset-[#090B0E]';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="실시간 가사 보기"
      style={{backgroundColor: resolvedCanvasHex, color: isLightSurface ? '#0B0D10' : '#FFFFFF'}}
      className="fixed inset-0 z-50 flex flex-col overflow-hidden transition-colors"
    >
      {/* Dynamic Blurred Album Backdrop + Theme-Aware Adaptive Scrim */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <img
          src={coverSrc}
          alt=""
          referrerPolicy="no-referrer"
          onError={(e) => {
            if (e.currentTarget.dataset.fallbackApplied) return;
            e.currentTarget.dataset.fallbackApplied = '1';
            e.currentTarget.src = pickStudioCover(track.title);
          }}
          className={`w-full h-full object-cover scale-110 blur-3xl saturate-150 ${
            isLightSurface ? 'opacity-20' : 'opacity-32'
          }`}
        />
        <div
          className="absolute inset-0"
          style={{
            background: `linear-gradient(to bottom, ${hexToRgba(
              resolvedCanvasHex,
              isLightSurface ? 0.78 : 0.72,
            )}, ${hexToRgba(resolvedCanvasHex, isLightSurface ? 0.88 : 0.84)}, ${hexToRgba(
              resolvedCanvasHex,
              isLightSurface ? 0.96 : 0.95,
            )})`,
          }}
        />
      </div>

      {/* Top Header Bar */}
      <header
        className={`relative z-10 flex items-center justify-between gap-3 px-4 sm:px-8 py-3.5 border-b ${borderLineClass} shrink-0`}
      >
        <div className="min-w-0">
          <p className={`text-xs font-medium truncate ${secondaryTextClass}`}>
            {playlistName ? `${playlistName} · 재생 중` : '지금 재생 중'} ·{' '}
            {getPlatformLabel(track.platform)}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <PlaybackSpeedControl
            value={playbackRate}
            onChange={onPlaybackRateChange}
            variant="overlay"
            isLightSurface={isLightSurface}
            alignPopover="bottom-right"
          />

          {lyrics?.synced && (
            <div className={`hidden lg:flex items-center gap-1 pr-2 mr-1 border-r ${borderLineClass}`}>
              <button
                type="button"
                onClick={() => applySyncOffsetChange(-0.5)}
                className={`px-2 py-1.5 text-xs font-mono tabular-nums rounded-lg min-h-[36px] ${
                  isLightSurface
                    ? 'text-[#0B0D10]/70 hover:text-[#0B0D10] hover:bg-black/8'
                    : 'text-white/70 hover:text-white hover:bg-white/10'
                }`}
                title="가사가 너무 빠를 때: 0.5초 늦게 표기"
              >
                -0.5s
              </button>
              <button
                type="button"
                onClick={() => setSyncPanelOpen((prev) => !prev)}
                className={`text-xs font-mono tabular-nums px-2 py-1.5 rounded-lg min-h-[36px] ${
                  syncPanelOpen || syncOffsetSec !== 0 || safeSyncScale !== 1
                    ? 'text-[var(--brand-accent)] font-semibold'
                    : mutedTextClass
                }`}
                title="가사 싱크 · 속도 미세 보정 열기"
              >
                {syncOffsetSec === 0 && safeSyncScale === 1
                  ? '싱크 0.0s'
                  : `싱크 ${syncOffsetSec >= 0 ? '+' : ''}${syncOffsetSec.toFixed(1)}s`}
              </button>
              <button
                type="button"
                onClick={() => applySyncOffsetChange(0.5)}
                className={`px-2 py-1.5 text-xs font-mono tabular-nums rounded-lg min-h-[36px] ${
                  isLightSurface
                    ? 'text-[#0B0D10]/70 hover:text-[#0B0D10] hover:bg-black/8'
                    : 'text-white/70 hover:text-white hover:bg-white/10'
                }`}
                title="가사가 너무 느릴 때: 0.5초 빠르게 표기"
              >
                +0.5s
              </button>
            </div>
          )}

          {lyrics?.synced && (
            <button
              type="button"
              onClick={() => setSyncPanelOpen((prev) => !prev)}
              aria-pressed={syncPanelOpen}
              className={`lg:hidden inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-xl transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
                syncPanelOpen
                  ? activeToggleBtnClass
                  : syncOffsetSec !== 0 || safeSyncScale !== 1
                    ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                    : softBtnClass
              }`}
            >
              싱크
            </button>
          )}

          {lyrics?.synced && (
            <button
              type="button"
              onClick={() => {
                setPickingTarget(null);
                setSyncPickMode((prev) => !prev);
              }}
              aria-pressed={syncPickMode}
              title="지금 들리는 가사 줄을 눌러 재생 위치와 가사를 즉시 맞춥니다"
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
                syncPickMode
                  ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                  : softBtnClass
              }`}
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">지금 재생 맞추기</span>
              <span className="sm:hidden">지금 맞추기</span>
            </button>
          )}

          {lyrics?.synced && (
            <button
              type="button"
              onClick={() => {
                setSyncPickMode(false);
                setLoopPanelOpen((prev) => !prev);
              }}
              aria-pressed={loopPanelOpen || Boolean(activeLoopForTrack)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
                activeLoopForTrack
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : loopPanelOpen
                    ? activeToggleBtnClass
                    : softBtnClass
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              구간반복
            </button>
          )}

          <button
            type="button"
            onClick={() => setSearchOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
              searchOpen ? activeToggleBtnClass : softBtnClass
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">다른 가사 검색</span>
            <span className="sm:hidden">검색</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="가사 화면 닫기"
            className={`inline-flex items-center justify-center w-10 h-10 rounded-xl transition-colors shrink-0 ${softBtnClass}`}
          >
            <ChevronDown className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* 1-Tap Tap-to-Sync Banner */}
      {lyrics?.synced && syncPickMode && (
        <div
          style={drawerBgStyle}
          className={`relative z-10 px-4 sm:px-8 py-2.5 border-b ${borderLineClass} backdrop-blur-md shrink-0`}
        >
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
            <p className={`text-xs font-medium ${primaryTextClass}`}>
              지금 귀에 들리는 가사 줄을 누르면 현재 재생 시점(
              <span className="font-mono tabular-nums">{formatDuration(currentTime)}</span>)에 즉시 맞춰집니다.
            </p>
            <button
              type="button"
              onClick={() => setSyncPickMode(false)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 min-h-[34px] ${softBtnClass}`}
            >
              취소
            </button>
          </div>
        </div>
      )}

      {/* Precision Lyrics Sync & Tempo Drift Calibration Drawer */}
      {lyrics?.synced && syncPanelOpen && (
        <div
          style={drawerBgStyle}
          className={`relative z-10 px-4 sm:px-8 py-3 border-b ${borderLineClass} backdrop-blur-md shrink-0`}
        >
          <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPickingTarget(null);
                  setSyncPickMode((prev) => !prev);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg min-h-[36px] ${
                  syncPickMode
                    ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                    : softBtnClass
                }`}
              >
                <Crosshair className="w-3.5 h-3.5" />
                들리는 가사 줄 눌러 맞추기
              </button>
              <span className={`text-xs font-semibold ${secondaryTextClass}`}>시점 보정:</span>
              <button
                type="button"
                onClick={() => applySyncOffsetChange(-0.5)}
                className={`px-2.5 py-1.5 text-xs font-mono rounded-lg min-h-[36px] ${softBtnClass}`}
                title="가사가 노래보다 빠를 때 늦춤"
              >
                -0.5s 늦춤
              </button>
              <button
                type="button"
                onClick={() => applySyncOffsetChange(-0.2)}
                className={`px-2.5 py-1.5 text-xs font-mono rounded-lg min-h-[36px] ${softBtnClass}`}
              >
                -0.2s
              </button>
              <span className={`px-2 text-xs font-mono tabular-nums font-semibold ${primaryTextClass}`}>
                {syncOffsetSec === 0 ? '0.0s' : `${syncOffsetSec > 0 ? '+' : ''}${syncOffsetSec.toFixed(1)}s`}
              </span>
              <button
                type="button"
                onClick={() => applySyncOffsetChange(0.2)}
                className={`px-2.5 py-1.5 text-xs font-mono rounded-lg min-h-[36px] ${softBtnClass}`}
              >
                +0.2s
              </button>
              <button
                type="button"
                onClick={() => applySyncOffsetChange(0.5)}
                className={`px-2.5 py-1.5 text-xs font-mono rounded-lg min-h-[36px] ${softBtnClass}`}
                title="가사가 노래보다 느릴 때 당김"
              >
                +0.5s 당김
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className={`text-xs font-semibold ${secondaryTextClass}`}>진행 속도:</span>
              <button
                type="button"
                onClick={() => applySyncScaleChange(-0.01)}
                className={`px-2.5 py-1.5 text-xs font-mono rounded-lg min-h-[36px] ${softBtnClass}`}
                title="갈수록 가사가 빨라질 때 늦추기"
              >
                -1% 느리게
              </button>
              <span className={`px-2 text-xs font-mono tabular-nums font-semibold ${primaryTextClass}`}>
                {safeSyncScale.toFixed(2)}x
              </span>
              <button
                type="button"
                onClick={() => applySyncScaleChange(0.01)}
                className={`px-2.5 py-1.5 text-xs font-mono rounded-lg min-h-[36px] ${softBtnClass}`}
                title="갈수록 가사가 느려질 때 빠르게"
              >
                +1% 빠르게
              </button>
              {lyrics.matchedDuration &&
                lyrics.matchedDuration > 30 &&
                Math.abs(safeDuration - lyrics.matchedDuration) >= 3 && (
                  <button
                    type="button"
                    onClick={() => {
                      const ratio = Number(
                        ((lyrics.matchedDuration || safeDuration) / safeDuration).toFixed(3),
                      );
                      applySyncCalibration(0, ratio);
                    }}
                    className="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] min-h-[36px]"
                    title="음원 길이와 가사 길이가 다를 때 비율을 자동으로 맞춥니다"
                  >
                    길이 비율 맞춤 ({formatDuration(safeDuration)} ↔ {formatDuration(lyrics.matchedDuration)})
                  </button>
                )}
              {(syncOffsetSec !== 0 || safeSyncScale !== 1) && (
                <button
                  type="button"
                  onClick={() => applySyncCalibration(0, 1)}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] min-h-[36px]"
                >
                  초기화
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* A-B Lyric Section Loop Controls Drawer */}
      {lyrics?.synced && (loopPanelOpen || activeLoopForTrack) && (
        <div
          style={drawerBgStyle}
          className={`relative z-10 px-4 sm:px-8 py-3 border-b ${borderLineClass} backdrop-blur-md shrink-0`}
        >
          <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSyncPickMode(false);
                  setPickingTarget((prev) => (prev === 'start' ? null : 'start'));
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-red-600 hover:bg-red-700 text-white transition-all whitespace-nowrap shrink-0 min-h-[40px] ${
                  pickingTarget === 'start'
                    ? `ring-2 ${isLightSurface ? 'ring-[#0B0D10]' : 'ring-white'} ring-offset-2 ${ringOffsetClass}`
                    : ''
                }`}
              >
                구간반복 시작가사 선택
                {effectiveStartIdx !== null && lyrics.lines[effectiveStartIdx]
                  ? ` (${formatDuration(lyrics.lines[effectiveStartIdx].timeSec)})`
                  : ''}
              </button>

              <button
                type="button"
                onClick={() => {
                  setSyncPickMode(false);
                  setPickingTarget((prev) => (prev === 'end' ? null : 'end'));
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-blue-600 hover:bg-blue-700 text-white transition-all whitespace-nowrap shrink-0 min-h-[40px] ${
                  pickingTarget === 'end'
                    ? `ring-2 ${isLightSurface ? 'ring-[#0B0D10]' : 'ring-white'} ring-offset-2 ${ringOffsetClass}`
                    : ''
                }`}
              >
                구간반복 끝가사 선택
                {effectiveEndIdx !== null && lyrics.lines[effectiveEndIdx]
                  ? ` (${formatDuration(lyrics.lines[effectiveEndIdx].timeSec)})`
                  : ''}
              </button>

              {activeLoopForTrack && (
                <button
                  type="button"
                  onClick={handleStopLoop}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
                >
                  구간반복 종료
                </button>
              )}
            </div>

            <p className={`text-xs ${secondaryTextClass}`}>
              {pickingTarget === 'start'
                ? '아래 가사에서 반복을 시작할 줄을 눌러주세요.'
                : pickingTarget === 'end'
                  ? '아래 가사에서 구간반복을 끝낼 줄을 눌러주세요.'
                  : activeLoopForTrack
                    ? `구간반복 재생 중 · ${formatDuration(activeLoopForTrack.startSec)} ~ ${formatDuration(activeLoopForTrack.endSec)}`
                    : effectiveStartIdx !== null
                      ? '시작 가사가 선택되었습니다. 파란색 버튼으로 끝가사를 선택하세요.'
                      : effectiveEndIdx !== null
                        ? '끝 가사가 선택되었습니다. 빨간색 버튼으로 시작가사를 선택하세요.'
                        : '빨간색 버튼으로 시작가사, 파란색 버튼으로 끝가사를 차례로 선택하세요.'}
            </p>
          </div>
        </div>
      )}

      {/* Optional Manual Lyrics Search Drawer */}
      {searchOpen && (
        <div
          style={drawerBgStyle}
          className={`relative z-10 px-4 sm:px-8 py-3 border-b ${borderLineClass} backdrop-blur-md shrink-0`}
        >
          <div className="max-w-5xl mx-auto space-y-2.5">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (searchQuery.trim()) {
                  onSearchLyrics(searchQuery.trim());
                }
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="가수명 + 곡 제목 입력 (예: 장범준 흔들리는 꽃들 속에서)"
                className={`flex-1 px-3.5 py-2 text-sm rounded-xl border focus:outline-none min-h-[40px] ${
                  isLightSurface
                    ? 'bg-black/5 border-black/15 text-[#0B0D10] placeholder:text-[#0B0D10]/45 focus:border-black/40'
                    : 'bg-white/10 border-white/15 text-white placeholder:text-white/40 focus:border-white/45'
                }`}
              />
              <button
                type="submit"
                disabled={loading || !searchQuery.trim()}
                className="px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] disabled:opacity-50 whitespace-nowrap shrink-0 min-h-[40px]"
              >
                가사 찾기
              </button>
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label="검색 닫기"
                className={`p-2 min-w-[40px] min-h-[40px] flex items-center justify-center ${secondaryTextClass}`}
              >
                <X className="w-4 h-4" />
              </button>
            </form>

            {candidates.length > 1 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {candidates.map((cand) => {
                  const selected =
                    lyrics?.matchedTitle === cand.matchedTitle &&
                    lyrics?.matchedArtist === cand.matchedArtist &&
                    lyrics?.synced === cand.synced &&
                    lyrics?.lines.length === cand.lines.length &&
                    (lyrics?.matchedDuration == null || !cand.duration || lyrics.matchedDuration === cand.duration);
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => onSelectCandidate(cand)}
                      className={`px-3 py-1.5 rounded-lg text-xs text-left transition-colors whitespace-nowrap shrink-0 border ${
                        selected
                          ? isLightSurface
                            ? 'border-[#0B0D10]/60 bg-black/12 text-[#0B0D10] font-semibold'
                            : 'border-white/60 bg-white/20 text-white font-semibold'
                          : isLightSurface
                            ? 'border-black/15 bg-black/5 text-[#0B0D10]/75 hover:bg-black/10'
                            : 'border-white/15 bg-white/5 text-white/75 hover:bg-white/10'
                      }`}
                    >
                      {cand.matchedArtist || track.artist} - {cand.matchedTitle || track.title} ·{' '}
                      {cand.synced ? '싱크 가사' : '일반 가사'}
                      {cand.duration ? ` · ${formatDuration(cand.duration)}` : ''}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main Split Stage */}
      <div className="relative z-10 flex-1 min-h-0 max-w-6xl w-full mx-auto px-4 sm:px-8 py-4 lg:py-8 grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-10">
        {/* Left Column (Desktop) / Compact Track Header (Mobile) */}
        <aside className="lg:col-span-5 flex lg:flex-col justify-between gap-4 lg:gap-5 shrink-0">
          <div className="flex lg:flex-col items-center lg:items-start gap-3.5 lg:gap-5 min-w-0 flex-1">
            <img
              src={coverSrc}
              alt={track.title}
              referrerPolicy="no-referrer"
              onError={(e) => {
                if (e.currentTarget.dataset.fallbackApplied) return;
                e.currentTarget.dataset.fallbackApplied = '1';
                e.currentTarget.src = pickStudioCover(track.title);
              }}
              className={`w-16 h-16 sm:w-20 sm:h-20 lg:w-full lg:max-w-[320px] lg:aspect-square rounded-xl lg:rounded-2xl object-cover shadow-2xl border ${borderLineClass} shrink-0`}
            />
            <div className="min-w-0 w-full">
              <h2
                className={`text-base sm:text-lg lg:text-2xl font-bold leading-snug truncate lg:whitespace-normal lg:line-clamp-2 ${primaryTextClass}`}
              >
                {track.title}
              </h2>
              <p className={`text-xs sm:text-sm mt-0.5 truncate ${secondaryTextClass}`}>
                {track.artist}
                {track.album ? ` · ${track.album}` : ''}
              </p>
              {lyrics && (
                <p className={`text-xs mt-1.5 truncate ${mutedTextClass}`}>
                  {lyrics.synced
                    ? '실시간 싱크 가사 · 줄을 누르면 해당 구간으로 이동'
                    : lyrics.lines.length > 0
                      ? '일반 가사 · 타임싱크 미지원'
                      : ''}
                </p>
              )}
            </div>
          </div>

          {/* Desktop Playback Controls & Next Up Queue */}
          <div className="hidden lg:flex flex-col gap-4 w-full max-w-[320px]">
            <div className="space-y-1.5">
              <input
                type="range"
                min={0}
                max={safeDuration}
                step={0.5}
                value={Math.min(currentTime, safeDuration)}
                onChange={(e) => onSeek(Number(e.target.value))}
                aria-label="재생 위치"
                className={`studio-range w-full h-1.5 rounded-full ${rangeTrackClass}`}
              />
              <div className={`flex items-center justify-between text-[11px] font-mono tabular-nums ${mutedTextClass}`}>
                <span>{formatDuration(currentTime)}</span>
                <span>{formatDuration(safeDuration)}</span>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={onToggleShuffle}
                aria-label="셔플 재생"
                className={`p-2 rounded-lg transition-colors min-w-[40px] min-h-[40px] flex items-center justify-center ${
                  shuffle
                    ? 'text-[var(--brand-accent)]'
                    : isLightSurface
                      ? 'text-[#0B0D10]/60 hover:text-[#0B0D10]'
                      : 'text-white/60 hover:text-white'
                }`}
              >
                <Shuffle className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onPrev}
                aria-label="이전 곡"
                className={`p-2 rounded-lg min-w-[40px] min-h-[40px] flex items-center justify-center ${
                  isLightSurface ? 'text-[#0B0D10]/85 hover:text-[#0B0D10]' : 'text-white/85 hover:text-white'
                }`}
              >
                <SkipBack className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? '일시정지' : '재생'}
                className="w-12 h-12 rounded-full bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] hover:scale-105 active:scale-95 transition-transform flex items-center justify-center shrink-0"
              >
                {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
              </button>
              <button
                type="button"
                onClick={onNext}
                aria-label="다음 곡"
                className={`p-2 rounded-lg min-w-[40px] min-h-[40px] flex items-center justify-center ${
                  isLightSurface ? 'text-[#0B0D10]/85 hover:text-[#0B0D10]' : 'text-white/85 hover:text-white'
                }`}
              >
                <SkipForward className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={onToggleRepeat}
                aria-label="반복 재생"
                className={`p-2 rounded-lg transition-colors min-w-[40px] min-h-[40px] flex items-center justify-center ${
                  repeat
                    ? 'text-[var(--brand-accent)]'
                    : isLightSurface
                      ? 'text-[#0B0D10]/60 hover:text-[#0B0D10]'
                      : 'text-white/60 hover:text-white'
                }`}
              >
                <Repeat className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onVolumeChange(volume > 0 ? 0 : 0.85)}
                aria-label="음소거 전환"
                className={`p-1.5 ${secondaryTextClass}`}
              >
                {volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                aria-label="볼륨"
                className={`studio-range flex-1 h-1 rounded-full ${rangeTrackClass}`}
              />
            </div>

            {upcomingTracks.length > 0 && (
              <div className={`pt-3 border-t ${borderLineClass} space-y-1.5`}>
                <p className={`text-[11px] font-medium flex items-center gap-1.5 ${mutedTextClass}`}>
                  <ListMusic className="w-3.5 h-3.5" />
                  다음 재생 대기열
                </p>
                <div className="space-y-1">
                  {upcomingTracks.map((nextItem) => (
                    <button
                      key={nextItem.id}
                      type="button"
                      onClick={() => onPlayQueueTrack(nextItem.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left text-xs transition-colors ${
                        isLightSurface
                          ? 'text-[#0B0D10]/80 hover:bg-black/8 hover:text-[#0B0D10]'
                          : 'text-white/75 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span className="truncate">
                        {nextItem.title} · {nextItem.artist}
                      </span>
                      <span className={`font-mono text-[11px] shrink-0 tabular-nums ${mutedTextClass}`}>
                        {formatDuration(nextItem.durationSec)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* Right Column: Scrollable Synchronized Lyrics Stage */}
        <section className="lg:col-span-7 relative flex flex-col min-h-0 flex-1">
          {userScrolling && lyrics?.synced && (
            <div className="absolute bottom-4 right-4 z-20">
              <button
                type="button"
                onClick={handleSnapToCurrentLine}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl shadow-xl whitespace-nowrap min-h-[38px] ${activeToggleBtnClass}`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                현재 가사 위치로
              </button>
            </div>
          )}

          <div
            ref={scrollContainerRef}
            onWheel={handleManualScrollIntent}
            onTouchMove={handleManualScrollIntent}
            className="flex-1 overflow-y-auto pr-2"
          >
            {loading ? (
              <div className="py-12 space-y-5">
                <div className={`flex items-center gap-2.5 text-sm ${secondaryTextClass}`}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>"{track.title}" 가사를 불러오는 중...</span>
                </div>
                <div className="space-y-4">
                  {[68, 82, 54, 76, 62, 88, 50].map((w, idx) => (
                    <div
                      key={idx}
                      style={{width: `${w}%`}}
                      className={`h-7 rounded-lg animate-pulse ${
                        isLightSurface ? 'bg-black/10' : 'bg-white/10'
                      }`}
                    />
                  ))}
                </div>
              </div>
            ) : error ? (
              <div className="py-16 text-center space-y-4">
                <Mic2 className={`w-9 h-9 mx-auto ${mutedTextClass}`} />
                <p className={`text-sm ${secondaryTextClass}`}>{error}</p>
                <button
                  type="button"
                  onClick={() => onSearchLyrics(`${track.artist} ${track.title}`.trim())}
                  className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl min-h-[40px] ${softBtnClass}`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  다시 시도
                </button>
              </div>
            ) : lyrics?.instrumental ? (
              <div className="py-20 text-center space-y-3">
                <Mic2 className={`w-10 h-10 mx-auto ${mutedTextClass}`} />
                <p className={`text-lg font-semibold ${primaryTextClass}`}>연주곡 (Instrumental)</p>
                <p className={`text-sm ${secondaryTextClass}`}>
                  보컬 가사가 없는 순수 연주 음원입니다.
                </p>
              </div>
            ) : lyrics && lyrics.lines.length > 0 ? (
              <div className={lyrics.synced ? 'py-[22vh] space-y-2' : 'py-6 space-y-3'}>
                {lyrics.lines.map((line, index) => {
                  const isSynced = lyrics.synced && line.timeSec >= 0;
                  const isActive = isSynced && index === activeLineIndex;
                  const isPast = isSynced && activeLineIndex >= 0 && index < activeLineIndex;

                  if (!isSynced) {
                    return (
                      <p
                        key={`${index}-${line.text.slice(0, 12)}`}
                        className={`text-lg sm:text-xl font-medium leading-relaxed py-0.5 ${primaryTextClass}`}
                      >
                        {line.text}
                      </p>
                    );
                  }

                  const isLoopStart = effectiveStartIdx === index;
                  const isLoopEnd = effectiveEndIdx === index;
                  const isInLoopSpan =
                    effectiveStartIdx !== null &&
                    effectiveEndIdx !== null &&
                    index > effectiveStartIdx &&
                    index < effectiveEndIdx;

                  let lineBorderClass = 'border border-transparent';
                  if (isLoopStart && isLoopEnd) {
                    lineBorderClass = isLightSurface
                      ? 'border border-emerald-600 bg-emerald-500/15'
                      : 'border border-emerald-400/80 bg-emerald-500/20';
                  } else if (isLoopStart) {
                    lineBorderClass = isLightSurface
                      ? 'border border-red-600 bg-red-500/15'
                      : 'border border-red-400/85 bg-red-500/20';
                  } else if (isLoopEnd) {
                    lineBorderClass = isLightSurface
                      ? 'border border-blue-600 bg-blue-500/15'
                      : 'border border-blue-400/85 bg-blue-500/20';
                  } else if (isInLoopSpan) {
                    lineBorderClass = isLightSurface
                      ? 'border border-black/15 bg-black/6'
                      : 'border border-white/15 bg-white/10';
                  } else if (isActive) {
                    lineBorderClass = isLightSurface
                      ? 'border border-transparent bg-black/8'
                      : 'border border-transparent bg-white/12';
                  }

                  const pickHoverClass = syncPickMode
                    ? 'hover:border-[var(--brand-accent)] hover:bg-[var(--brand-accent)]/15'
                    : pickingTarget === 'start'
                      ? 'hover:border-red-500/80 hover:bg-red-500/15'
                      : pickingTarget === 'end'
                        ? 'hover:border-blue-500/80 hover:bg-blue-500/15'
                        : isLightSurface
                          ? 'hover:bg-black/6'
                          : 'hover:bg-white/6';

                  const lineTextColorClass = isActive
                    ? primaryTextClass
                    : isPast && !isInLoopSpan && !isLoopStart && !isLoopEnd
                      ? isLightSurface
                        ? 'text-[#0B0D10]/40 hover:text-[#0B0D10]/85'
                        : 'text-white/38 hover:text-white/80'
                      : isLightSurface
                        ? 'text-[#0B0D10]/72 hover:text-[#0B0D10]'
                        : 'text-white/68 hover:text-white';

                  return (
                    <button
                      key={`${index}-${line.timeSec}`}
                      ref={(el) => {
                        lineRefs.current[index] = el;
                      }}
                      type="button"
                      onClick={() => handleLyricLineClick(index, line.timeSec)}
                      className={`group w-full text-left px-3 py-2.5 rounded-xl transition-all duration-200 flex items-baseline justify-between gap-4 ${lineBorderClass} ${pickHoverClass} ${lineTextColorClass} ${
                        isActive ? 'scale-[1.01]' : ''
                      }`}
                    >
                      <span
                        className={
                          isActive
                            ? `text-xl sm:text-3xl font-bold leading-snug tracking-tight ${primaryTextClass}`
                            : 'text-lg sm:text-2xl font-semibold leading-snug'
                        }
                      >
                        {line.text}
                      </span>
                      <span className="flex items-center gap-2 shrink-0">
                        {syncPickMode && (
                          <span className="text-[11px] font-semibold whitespace-nowrap opacity-0 group-hover:opacity-100 text-[var(--brand-accent)] transition-opacity">
                            여기에 맞추기
                          </span>
                        )}
                        {isLoopStart && (
                          <span
                            className={`text-[11px] font-semibold whitespace-nowrap ${
                              isLightSurface ? 'text-red-700' : 'text-red-300'
                            }`}
                          >
                            시작
                          </span>
                        )}
                        {isLoopEnd && (
                          <span
                            className={`text-[11px] font-semibold whitespace-nowrap ${
                              isLightSurface ? 'text-blue-700' : 'text-blue-300'
                            }`}
                          >
                            끝
                          </span>
                        )}
                        <span
                          className={`font-mono text-[11px] tabular-nums opacity-0 group-hover:opacity-100 transition-opacity ${mutedTextClass}`}
                        >
                          {formatDuration(line.timeSec)}
                        </span>
                      </span>
                    </button>
                  );
                })}

                <div className={`pt-8 text-xs ${mutedTextClass}`}>
                  가사 제공: {lyrics.source}
                  {lyrics.matchedTitle ? ` · ${lyrics.matchedArtist} - ${lyrics.matchedTitle}` : ''}
                </div>
              </div>
            ) : (
              <div className="py-16 text-center space-y-4 max-w-md mx-auto">
                <Mic2 className={`w-10 h-10 mx-auto ${mutedTextClass}`} />
                <div className="space-y-1.5">
                  <p className={`text-base font-semibold ${primaryTextClass}`}>
                    일치하는 가사를 아직 찾지 못했습니다
                  </p>
                  <p className={`text-xs leading-relaxed ${secondaryTextClass}`}>
                    곡 제목이나 아티스트 이름을 간단하게 입력해 다시 검색해 보세요.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] min-h-[40px]"
                >
                  <Search className="w-3.5 h-3.5" />
                  곡명 · 가수로 가사 검색하기
                </button>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Mobile Compact Bottom Playback Controls */}
      <footer
        style={drawerBgStyle}
        className={`lg:hidden relative z-10 px-4 pt-3 pb-4 border-t ${borderLineClass} backdrop-blur-md space-y-2.5 shrink-0`}
      >
        <div className="flex items-center gap-2.5">
          <span className={`font-mono text-[11px] tabular-nums w-10 text-right ${mutedTextClass}`}>
            {formatDuration(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={safeDuration}
            step={0.5}
            value={Math.min(currentTime, safeDuration)}
            onChange={(e) => onSeek(Number(e.target.value))}
            aria-label="재생 위치"
            className={`studio-range flex-1 h-1.5 rounded-full ${rangeTrackClass}`}
          />
          <span className={`font-mono text-[11px] tabular-nums w-10 ${mutedTextClass}`}>
            {formatDuration(safeDuration)}
          </span>
        </div>

        <div className="flex items-center justify-between max-w-sm mx-auto">
          <button
            type="button"
            onClick={onToggleShuffle}
            aria-label="셔플 재생"
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center ${
              shuffle ? 'text-[var(--brand-accent)]' : mutedTextClass
            }`}
          >
            <Shuffle className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onPrev}
            aria-label="이전 곡"
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center ${primaryTextClass}`}
          >
            <SkipBack className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? '일시정지' : '재생'}
            className="w-12 h-12 rounded-full bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] flex items-center justify-center shrink-0"
          >
            {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={onNext}
            aria-label="다음 곡"
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center ${primaryTextClass}`}
          >
            <SkipForward className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={onToggleRepeat}
            aria-label="반복 재생"
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center ${
              repeat ? 'text-[var(--brand-accent)]' : mutedTextClass
            }`}
          >
            <Repeat className="w-4 h-4" />
          </button>
        </div>
      </footer>
    </div>
  );
};
