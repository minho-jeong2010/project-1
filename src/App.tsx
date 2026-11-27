import {
  Download,
  FileAudio,
  FolderPlus,
  HardDriveDownload,
  Home,
  Library,
  Link2,
  ListMusic,
  Loader2,
  Lock,
  Mic2,
  Moon,
  Palette,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  Sparkles,
  Sun,
  Trash2,
  Undo2,
  Unlock,
  Wand2,
  X,
} from 'lucide-react';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AddMediaStudio} from './components/AddMediaStudio';
import {AudioPlayerBar} from './components/AudioPlayerBar';
import {HomeShowcase} from './components/HomeShowcase';
import {
  type LyricCandidateOption,
  type LyricLoopRange,
  LyricsOverlay,
} from './components/LyricsOverlay';
import {clampPlaybackSpeed} from './components/PlaybackSpeedControl';
import {OfflineIndicator, PWAInstallButton} from './components/PWAInstallButton';
import {PlatformExportModal} from './components/PlatformExportModal';
import {PlaylistBuilderModal} from './components/PlaylistBuilderModal';
import {SwipeablePlaylistTrack} from './components/SwipeablePlaylistTrack';
import {VaultSecurityView} from './components/VaultSecurityView';
import {cryptoVault, type VaultSecurityInfo} from './services/cryptoVault';
import {
  STRATEGY_LABELS,
  composeCustomPlaylist,
  refreshPlaylistForLibrary,
} from './services/playlistCurator';
import type {
  AudioOrigin,
  CurationStrategy,
  CustomPlaylist,
  LinkHistoryEntry,
  PlaylistCreationMode,
  SearchCandidate,
  TrackLyrics,
  TrackMetadata,
} from './types';
import {
  formatBytes,
  formatDuration,
  getAudioOriginLabel,
  getPlatformLabel,
  isSafeDisplayUrl,
  pickStudioCover,
} from './utils/format';

import {
  DEFAULT_ACCENT_COLOR,
  PRESET_THEME_COLORS,
  applyCustomAccentTheme,
  getAccessibleForeground,
} from './utils/themeColor';

type ActiveTab = 'home' | 'playlists' | 'vault' | 'add' | 'security';

interface UndoToastState {
  playlistId: string;
  track: TrackMetadata;
  index: number;
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [accentColor, setAccentColor] = useState<string>(DEFAULT_ACCENT_COLOR);
  const [customBgColor, setCustomBgColor] = useState<string | null>(null);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const colorPopoverRef = useRef<HTMLDivElement | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('home');
  const [addStudioMode, setAddStudioMode] = useState<'link' | 'search' | 'file'>('link');

  // Vault state
  const [vaultReady, setVaultReady] = useState(false);
  const [vaultInitError, setVaultInitError] = useState('');
  const [vaultLocked, setVaultLocked] = useState(false);
  const [unlockPasscode, setUnlockPasscode] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [securityInfo, setSecurityInfo] = useState<VaultSecurityInfo | null>(null);

  // Core data state
  const [tracks, setTracks] = useState<TrackMetadata[]>([]);
  const [playlists, setPlaylists] = useState<CustomPlaylist[]>([]);
  const [history, setHistory] = useState<LinkHistoryEntry[]>([]);
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);

  // Modals & UI feedback
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderInitialMode, setBuilderInitialMode] = useState<PlaylistCreationMode>('similar_expand');
  const [playlistCreatingStatus, setPlaylistCreatingStatus] = useState<string | null>(null);
  const [refreshingPlaylistId, setRefreshingPlaylistId] = useState<string | null>(null);
  const [appendingPlaylistId, setAppendingPlaylistId] = useState<string | null>(null);
  const [appendProgressText, setAppendProgressText] = useState<string | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [vaultFilter, setVaultFilter] = useState('');
  const [vaultPlatformFilter, setVaultPlatformFilter] = useState('all');
  const [upgradingQuality, setUpgradingQuality] = useState(false);
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);
  const [exportingGithubZip, setExportingGithubZip] = useState(false);
  const [exportingStandaloneHtml, setExportingStandaloneHtml] = useState(false);

  const openPlaylistBuilder = useCallback((mode: PlaylistCreationMode = 'similar_expand') => {
    setBuilderInitialMode(mode);
    setBuilderOpen(true);
  }, []);

  const openAddStudio = useCallback((mode: 'link' | 'search' | 'file' = 'link') => {
    setAddStudioMode(mode);
    setActiveTab('add');
  }, []);

  // Local MP3 replace upload ref
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingTrackId, setReplacingTrackId] = useState<string | null>(null);

  // Audio player state
  const [queueTrackIds, setQueueTrackIds] = useState<string[]>([]);
  const [currentTrackId, setCurrentTrackId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [playbackRate, setPlaybackRate] = useState(1);
  const playbackRateRef = useRef(1);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [lyricsError, setLyricsError] = useState('');
  const [lyricsCandidatesMap, setLyricsCandidatesMap] = useState<
    Record<string, LyricCandidateOption[]>
  >({});
  const lyricsFetchedTrackIdsRef = useRef<Set<string>>(new Set());
  const [lyricLoop, setLyricLoop] = useState<LyricLoopRange | null>(null);
  const lyricLoopRef = useRef<LyricLoopRange | null>(null);
  const currentTrackIdRef = useRef<string | null>(null);
  const playlistsRef = useRef<CustomPlaylist[]>(playlists);
  const tracksRef = useRef<TrackMetadata[]>(tracks);
  const historyRef = useRef<LinkHistoryEntry[]>(history);
  const showTempBannerRef = useRef<(msg: string) => void>(() => {});
  const playRequestSeqRef = useRef(0);
  const bannerTimerRef = useRef<number | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const currentBlobUrlRef = useRef<string | null>(null);
  const pendingSeekRef = useRef<{
    targetSec: number;
    lastRequestSec: number;
    attempts: number;
    expiresAtMs: number;
  } | null>(null);

  useEffect(() => {
    playlistsRef.current = playlists;
  }, [playlists]);

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    lyricLoopRef.current = lyricLoop;
  }, [lyricLoop]);

  useEffect(() => {
    currentTrackIdRef.current = currentTrackId;
    setLyricLoop((prev) => (prev && prev.trackId === currentTrackId ? prev : null));
  }, [currentTrackId]);

  // Sync Tailwind dark class, theme-color meta, and custom accent CSS variables
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute(
        'content',
        customBgColor || (theme === 'dark' ? '#0B0D10' : '#F6F7F9'),
      );
    }
  }, [theme, customBgColor]);

  useEffect(() => {
    applyCustomAccentTheme(accentColor, customBgColor);
  }, [accentColor, customBgColor]);

  useEffect(() => {
    if (!colorPickerOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (colorPopoverRef.current && !colorPopoverRef.current.contains(e.target as Node)) {
        setColorPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [colorPickerOpen]);

  const persistThemePreferences = useCallback(
    async (nextMode: 'dark' | 'light', nextAccent: string, nextBg: string | null) => {
      if (!cryptoVault.isUnlocked()) return;
      try {
        await cryptoVault.saveThemePrefs({
          mode: nextMode,
          accentColor: nextAccent,
          customBgColor: nextBg,
        });
      } catch {
        // ignore if locked
      }
    },
    [],
  );

  const refreshSecurityInfo = useCallback(async () => {
    try {
      const info = await cryptoVault.getSecurityInfo();
      setSecurityInfo(info);
    } catch {
      // ignore
    }
  }, []);

  const loadVaultData = useCallback(async () => {
    const snap = await cryptoVault.loadSnapshot();
    setTracks(snap.tracks);
    setPlaylists(snap.playlists);
    setHistory(snap.history);
    if (snap.themePrefs) {
      setTheme(snap.themePrefs.mode);
      setAccentColor(snap.themePrefs.accentColor || DEFAULT_ACCENT_COLOR);
      setCustomBgColor(snap.themePrefs.customBgColor ?? null);
    }
    if (snap.playlists.length > 0) {
      setActivePlaylistId((prev) =>
        prev && snap.playlists.some((p) => p.id === prev) ? prev : snap.playlists[0].id,
      );
    } else {
      setActivePlaylistId(null);
    }
    await refreshSecurityInfo();
  }, [refreshSecurityInfo]);

  // Initialize AES-GCM encrypted IndexedDB vault
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const {requiresPasscode} = await cryptoVault.init();
        if (!mounted) return;
        if (requiresPasscode) {
          setVaultLocked(true);
          setVaultReady(true);
          await refreshSecurityInfo();
        } else {
          await loadVaultData();
          if (mounted) setVaultReady(true);
        }
      } catch (err) {
        if (mounted) {
          setVaultInitError(
            err instanceof Error
              ? err.message
              : '브라우저 보안 저장소(IndexedDB)를 초기화하지 못했습니다. 일반 브라우저 창에서 다시 시도해 주세요.',
          );
          setVaultReady(true);
        }
      }
    })();
    return () => {
      mounted = false;
      if (bannerTimerRef.current) {
        window.clearTimeout(bannerTimerRef.current);
      }
      if (currentBlobUrlRef.current) {
        URL.revokeObjectURL(currentBlobUrlRef.current);
      }
    };
  }, [loadVaultData, refreshSecurityInfo]);

  const showTempBanner = useCallback((msg: string) => {
    setFeedbackBanner(msg);
    if (bannerTimerRef.current) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setFeedbackBanner((cur) => (cur === msg ? null : cur));
    }, 4000);
  }, []);

  useEffect(() => {
    showTempBannerRef.current = showTempBanner;
  }, [showTempBanner]);

  const handleDownloadGithubBundle = useCallback(async () => {
    if (exportingGithubZip) return;
    setExportingGithubZip(true);
    try {
      const resp = await fetch('/api/export-github-bundle');
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => null)) as {error?: string} | null;
        throw new Error(errData?.error || 'GitHub 공유용 압축 파일을 생성하지 못했습니다.');
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sona-vault-github.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showTempBanner('GitHub · Vercel 배포용 압축 파일(sona-vault-github.zip)을 내려받았습니다.');
    } catch (err) {
      showTempBanner(
        err instanceof Error ? err.message : 'GitHub 공유용 소스 내려받기에 실패했습니다.',
      );
    } finally {
      setExportingGithubZip(false);
    }
  }, [exportingGithubZip, showTempBanner]);

  const handleDownloadStandaloneHtml = useCallback(async () => {
    if (exportingStandaloneHtml) return;
    setExportingStandaloneHtml(true);
    try {
      const resp = await fetch('/api/export-standalone-html');
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => null)) as {error?: string} | null;
        throw new Error(errData?.error || 'index.html 파일을 생성하지 못했습니다.');
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'index.html';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showTempBanner('더블 클릭 실행 · Vercel 배포 가능한 단일 index.html을 내려받았습니다.');
    } catch (err) {
      showTempBanner(
        err instanceof Error ? err.message : 'index.html 내려받기에 실패했습니다.',
      );
    } finally {
      setExportingStandaloneHtml(false);
    }
  }, [exportingStandaloneHtml, showTempBanner]);

  // Setup persistent HTMLAudioElement + Web Audio Analyser
  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.volume = volume;
    audioRef.current = audio;

    const onTimeUpdate = () => {
      if (
        audio.seeking ||
        (pendingSeekRef.current && performance.now() < pendingSeekRef.current.expiresAtMs)
      ) {
        return;
      }
      const t = audio.currentTime || 0;
      const activeLoop = lyricLoopRef.current;
      if (
        activeLoop &&
        activeLoop.trackId === currentTrackIdRef.current &&
        t >= activeLoop.endSec
      ) {
        pendingSeekRef.current = {
          targetSec: activeLoop.startSec,
          lastRequestSec: activeLoop.startSec,
          attempts: 0,
          expiresAtMs: performance.now() + 600,
        };
        audio.currentTime = activeLoop.startSec;
        setCurrentTime(activeLoop.startSec);
        if (audio.paused) {
          void audio.play().catch(() => {});
        }
        return;
      }
      setCurrentTime(t);
    };

    const onSeeked = () => {
      const actual = audio.currentTime || 0;
      const pending = pendingSeekRef.current;
      if (pending) {
        const diff = pending.targetSec - actual;
        if (Math.abs(diff) > 0.08 && Math.abs(diff) < 25 && pending.attempts < 2) {
          const rawDuration = audio.duration;
          const maxTime =
            Number.isFinite(rawDuration) && rawDuration > 0.2
              ? Math.max(0, rawDuration - 0.05)
              : Math.max(0, pending.targetSec + diff);
          const nextReq = Math.min(maxTime, Math.max(0, pending.lastRequestSec + diff));
          if (Math.abs(nextReq - pending.lastRequestSec) >= 0.03) {
            pending.attempts += 1;
            pending.lastRequestSec = nextReq;
            pending.expiresAtMs = performance.now() + 600;
            audio.currentTime = nextReq;
            setCurrentTime(pending.targetSec);
            return;
          }
        }
        pendingSeekRef.current = null;
      }
      setCurrentTime(actual);
    };

    const applyRateToAudio = (el: HTMLAudioElement) => {
      const rate = playbackRateRef.current;
      el.defaultPlaybackRate = rate;
      el.playbackRate = rate;
      const pitchEl = el as HTMLAudioElement & {
        preservesPitch?: boolean;
        mozPreservesPitch?: boolean;
        webkitPreservesPitch?: boolean;
      };
      pitchEl.preservesPitch = true;
      pitchEl.mozPreservesPitch = true;
      pitchEl.webkitPreservesPitch = true;
    };

    const onLoadedMeta = () => {
      const realDur = audio.duration;
      setDuration(realDur || 0);
      applyRateToAudio(audio);
      const activeId = currentTrackIdRef.current;
      if (activeId && Number.isFinite(realDur) && realDur > 10) {
        const matchedTrack = tracksRef.current.find((t) => t.id === activeId);
        if (matchedTrack && Math.abs(realDur - (matchedTrack.durationSec || 0)) > 3) {
          const roundedDur = Math.round(realDur);
          const nextTracks = tracksRef.current.map((t) =>
            t.id === activeId ? {...t, durationSec: roundedDur} : t,
          );
          tracksRef.current = nextTracks;
          setTracks(nextTracks);
          void cryptoVault.saveTracks(nextTracks).catch(() => {});
        }
      }
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onAudioError = () => {
      pendingSeekRef.current = null;
      setIsPlaying(false);
      if (audio.src && audio.src !== window.location.href) {
        showTempBannerRef.current('오디오를 재생하지 못했습니다. 다른 곡을 선택하거나 다시 시도해 주세요.');
      }
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('seeked', onSeeked);
    audio.addEventListener('loadedmetadata', onLoadedMeta);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('error', onAudioError);

    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('seeked', onSeeked);
      audio.removeEventListener('loadedmetadata', onLoadedMeta);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('error', onAudioError);
    };
  }, []);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
    }
  }, [volume]);

  useEffect(() => {
    const clamped = clampPlaybackSpeed(playbackRate);
    playbackRateRef.current = clamped;
    const audio = audioRef.current;
    if (audio) {
      audio.defaultPlaybackRate = clamped;
      audio.playbackRate = clamped;
      const pitchEl = audio as HTMLAudioElement & {
        preservesPitch?: boolean;
        mozPreservesPitch?: boolean;
        webkitPreservesPitch?: boolean;
      };
      pitchEl.preservesPitch = true;
      pitchEl.mozPreservesPitch = true;
      pitchEl.webkitPreservesPitch = true;
    }
  }, [playbackRate]);

  // 60fps frame-accurate playback clock while lyrics overlay is open (eliminates 250-500ms timeupdate lag across 0.25x-4x speeds)
  useEffect(() => {
    if (!lyricsOpen || !isPlaying) return;
    let rafId = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        if (
          audio.seeking ||
          (pendingSeekRef.current && performance.now() < pendingSeekRef.current.expiresAtMs)
        ) {
          rafId = window.requestAnimationFrame(tick);
          return;
        }
        const t = audio.currentTime || 0;
        const activeLoop = lyricLoopRef.current;
        if (
          activeLoop &&
          activeLoop.trackId === currentTrackIdRef.current &&
          t >= activeLoop.endSec
        ) {
          pendingSeekRef.current = {
            targetSec: activeLoop.startSec,
            lastRequestSec: activeLoop.startSec,
            attempts: 0,
            expiresAtMs: performance.now() + 600,
          };
          audio.currentTime = activeLoop.startSec;
          setCurrentTime(activeLoop.startSec);
        } else {
          setCurrentTime(t);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [lyricsOpen, isPlaying]);

  const seekAudioToTime = useCallback((targetSec: number, autoPlay = false) => {
    const audio = audioRef.current;
    if (!audio) return;
    const rawDuration = audio.duration;
    const maxTime =
      Number.isFinite(rawDuration) && rawDuration > 0.2
        ? Math.max(0, rawDuration - 0.05)
        : Math.max(0, targetSec);
    const clamped = Math.min(maxTime, Math.max(0, targetSec));
    pendingSeekRef.current = {
      targetSec: clamped,
      lastRequestSec: clamped,
      attempts: 0,
      expiresAtMs: performance.now() + 600,
    };
    audio.currentTime = clamped;
    setCurrentTime(clamped);
    if (audioContextRef.current?.state === 'suspended' && (autoPlay || !audio.paused)) {
      void audioContextRef.current.resume().catch(() => {});
    }
    if (autoPlay && audio.paused) {
      void audio.play().catch(() => {});
    }
  }, []);

  const ensureAudioAnalyser = () => {
    if (!audioRef.current || analyserRef.current) return;
    try {
      const Ctx = window.AudioContext || (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
      let ctx: AudioContext;
      try {
        ctx = new Ctx({latencyHint: 'playback'});
      } catch {
        ctx = new Ctx();
      }
      const source = ctx.createMediaElementSource(audioRef.current);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      audioContextRef.current = ctx;
      analyserRef.current = analyser;
    } catch {
      // Fallback if Web Audio API cannot attach
    }
  };

  const trackMap = useMemo(() => new Map(tracks.map((t) => [t.id, t])), [tracks]);
  const vaultTracks = useMemo(() => tracks.filter((t) => !t.playlistOnly), [tracks]);

  const playTrackById = useCallback(
    async (trackId: string, customQueue?: string[]) => {
      const reqId = ++playRequestSeqRef.current;
      if (customQueue) {
        setQueueTrackIds(customQueue);
      } else if (queueTrackIds.length === 0) {
        setQueueTrackIds(vaultTracks.map((t) => t.id));
      }

      const audio = audioRef.current;
      if (!audio) return;

      if (currentTrackId === trackId && audio.src) {
        try {
          if (audioContextRef.current?.state === 'suspended') {
            await audioContextRef.current.resume();
          }
          if (reqId !== playRequestSeqRef.current) return;
          if (audio.paused) {
            await audio.play();
          } else {
            audio.pause();
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          showTempBanner('오디오 재생을 시작하지 못했습니다. 재생 버튼을 다시 눌러주세요.');
        }
        return;
      }

      const blob = await cryptoVault.loadDecryptedAudioBlob(trackId);
      if (reqId !== playRequestSeqRef.current) return;
      if (!blob) {
        showTempBanner('암호화된 오디오 데이터를 불러오지 못했습니다.');
        return;
      }

      if (currentBlobUrlRef.current) {
        URL.revokeObjectURL(currentBlobUrlRef.current);
      }
      const objectUrl = URL.createObjectURL(blob);
      currentBlobUrlRef.current = objectUrl;

      ensureAudioAnalyser();
      if (audioContextRef.current?.state === 'suspended') {
        await audioContextRef.current.resume().catch(() => {});
      }
      if (reqId !== playRequestSeqRef.current) return;

      pendingSeekRef.current = null;
      setCurrentTrackId(trackId);
      setCurrentTime(0);
      setDuration(0);
      audio.src = objectUrl;
      audio.defaultPlaybackRate = playbackRateRef.current;
      audio.playbackRate = playbackRateRef.current;
      try {
        await audio.play();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        showTempBanner('오디오 재생을 시작하지 못했습니다. 재생 버튼을 눌러주세요.');
      }
    },
    [currentTrackId, queueTrackIds.length, showTempBanner, vaultTracks],
  );

  const handleNextTrack = useCallback(() => {
    const validQueue = queueTrackIds.filter((id) => trackMap.has(id));
    const activeQueue = validQueue.length > 0 ? validQueue : tracksRef.current.map((t) => t.id);
    if (activeQueue.length === 0) return;

    if (shuffle && activeQueue.length > 1) {
      const candidates = activeQueue.filter((id) => id !== currentTrackId);
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      if (pick) void playTrackById(pick, activeQueue);
      return;
    }

    const idx = currentTrackId ? activeQueue.indexOf(currentTrackId) : -1;
    const nextIdx = idx + 1 < activeQueue.length ? idx + 1 : 0;
    void playTrackById(activeQueue[nextIdx], activeQueue);
  }, [currentTrackId, playTrackById, queueTrackIds, shuffle, trackMap]);

  const handlePrevTrack = useCallback(() => {
    const validQueue = queueTrackIds.filter((id) => trackMap.has(id));
    const activeQueue = validQueue.length > 0 ? validQueue : tracksRef.current.map((t) => t.id);
    if (activeQueue.length === 0) return;
    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      return;
    }
    const idx = currentTrackId ? activeQueue.indexOf(currentTrackId) : 0;
    const prevIdx = idx - 1 >= 0 ? idx - 1 : activeQueue.length - 1;
    void playTrackById(activeQueue[prevIdx], activeQueue);
  }, [currentTrackId, playTrackById, queueTrackIds, trackMap]);

  useEffect(() => {
    if (!lyricLoop || !isPlaying) return;
    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (!audio) return;
      if (
        lyricLoop.trackId === currentTrackIdRef.current &&
        audio.currentTime >= lyricLoop.endSec
      ) {
        audio.currentTime = lyricLoop.startSec;
        setCurrentTime(lyricLoop.startSec);
        if (audio.paused) {
          void audio.play().catch(() => {});
        }
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [lyricLoop, isPlaying]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onEnded = () => {
      const activeLoop = lyricLoopRef.current;
      if (activeLoop && activeLoop.trackId === currentTrackIdRef.current) {
        audio.currentTime = activeLoop.startSec;
        setCurrentTime(activeLoop.startSec);
        void audio.play().catch(() => {});
        return;
      }
      if (repeat) {
        audio.currentTime = 0;
        void audio.play().catch(() => {});
      } else if (queueTrackIds.length === 1) {
        audio.currentTime = 0;
        setCurrentTime(0);
        setIsPlaying(false);
      } else {
        handleNextTrack();
      }
    };
    audio.addEventListener('ended', onEnded);
    return () => audio.removeEventListener('ended', onEnded);
  }, [handleNextTrack, queueTrackIds.length, repeat]);

  // Add track from link or search result (MP3 extract + AES-GCM encrypt)
  const handleAddTrackFromExtract = async (payload: {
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
  }): Promise<TrackMetadata> => {
    const resp = await fetch('/api/extract-mp3', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.error || 'MP3 추출에 실패했습니다.');
    }

    const originHeader = (resp.headers.get('X-Audio-Origin') || 'direct-stream') as AudioOrigin;
    const durationHeader = Number(resp.headers.get('X-Audio-Duration') || payload.durationSec || 180);
    const bitrateHeader = Number(resp.headers.get('X-Audio-Bitrate') || 320);
    const mp3Buffer = await resp.arrayBuffer();

    const trackId = crypto.randomUUID();
    await cryptoVault.saveEncryptedAudio(trackId, mp3Buffer);

    const newTrack: TrackMetadata = {
      id: trackId,
      title: payload.title,
      artist: payload.artist,
      album: payload.album,
      platform: payload.platform,
      sourceUrl: payload.sourceUrl,
      artworkUrl: payload.artworkUrl || pickStudioCover(payload.title),
      durationSec: durationHeader,
      bitrateKbps: bitrateHeader,
      fileSizeBytes: mp3Buffer.byteLength,
      audioOrigin: originHeader,
      videoId: payload.videoId,
      spotifyTrackId: payload.spotifyTrackId,
      previewUrl: payload.previewUrl,
      addedAt: Date.now(),
      offlineCached: true,
    };

    const nextTracks = [newTrack, ...tracksRef.current];
    const nextHistory: LinkHistoryEntry[] = [
      {
        id: crypto.randomUUID(),
        url: payload.sourceUrl,
        title: newTrack.title,
        artist: newTrack.artist,
        platform: newTrack.platform,
        artworkUrl: newTrack.artworkUrl,
        trackId: newTrack.id,
        createdAt: Date.now(),
      },
      ...historyRef.current,
    ].slice(0, 100);

    tracksRef.current = nextTracks;
    historyRef.current = nextHistory;
    setTracks(nextTracks);
    setHistory(nextHistory);
    await Promise.all([
      cryptoVault.saveTracks(nextTracks),
      cryptoVault.saveHistory(nextHistory),
    ]);
    void refreshSecurityInfo();

    return newTrack;
  };

  // Add track from local video/audio file (ffmpeg MP3 transcode + encrypt)
  const handleAddTrackFromFile = async (
    file: File,
    customTitle?: string,
    customArtist?: string,
  ): Promise<TrackMetadata> => {
    const form = new FormData();
    form.append('file', file);
    if (customTitle) form.append('title', customTitle);
    if (customArtist) form.append('artist', customArtist);

    const resp = await fetch('/api/transcode-file', {
      method: 'POST',
      body: form,
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.error || '파일 변환에 실패했습니다.');
    }

    const durationHeader = Number(resp.headers.get('X-Audio-Duration') || 30);
    const bitrateHeader = Number(resp.headers.get('X-Audio-Bitrate') || 320);
    const mp3Buffer = await resp.arrayBuffer();

    const title = customTitle || file.name.replace(/\.[a-z0-9]+$/i, '');
    const artist = customArtist || '로컬 추출 MP3';
    const trackId = crypto.randomUUID();

    await cryptoVault.saveEncryptedAudio(trackId, mp3Buffer);

    const newTrack: TrackMetadata = {
      id: trackId,
      title,
      artist,
      album: 'Music 로컬',
      platform: 'local_file',
      sourceUrl: `local://${file.name}`,
      artworkUrl: pickStudioCover(title),
      durationSec: durationHeader,
      bitrateKbps: bitrateHeader,
      fileSizeBytes: mp3Buffer.byteLength,
      audioOrigin: 'local-transcode',
      addedAt: Date.now(),
      offlineCached: true,
    };

    const nextTracks = [newTrack, ...tracksRef.current];
    tracksRef.current = nextTracks;
    await cryptoVault.saveTracks(nextTracks);
    setTracks(nextTracks);
    await refreshSecurityInfo();
    return newTrack;
  };

  // Upgrade/replace an existing track's audio with a local video/audio file converted to MP3
  const handleReplaceTrackAudio = async (trackId: string, file: File) => {
    const target = trackMap.get(trackId);
    if (!target) return;

    const form = new FormData();
    form.append('file', file);
    form.append('title', target.title);
    form.append('artist', target.artist);
    form.append('album', target.album);

    const resp = await fetch('/api/transcode-file', {method: 'POST', body: form});
    if (!resp.ok) {
      showTempBanner('선택한 파일을 MP3로 변환하지 못했습니다.');
      return;
    }

    const durationHeader = Number(resp.headers.get('X-Audio-Duration') || target.durationSec);
    const bitrateHeader = Number(resp.headers.get('X-Audio-Bitrate') || 320);
    const mp3Buffer = await resp.arrayBuffer();
    await cryptoVault.saveEncryptedAudio(trackId, mp3Buffer);

    const nextTracks = tracksRef.current.map((t) =>
      t.id === trackId
        ? {
            ...t,
            durationSec: durationHeader,
            bitrateKbps: bitrateHeader,
            fileSizeBytes: mp3Buffer.byteLength,
            audioOrigin: 'local-transcode' as const,
            offlineCached: true,
          }
        : t,
    );
    tracksRef.current = nextTracks;
    await cryptoVault.saveTracks(nextTracks);
    setTracks(nextTracks);
    await refreshSecurityInfo();
    showTempBanner(`"${target.title}" 오디오가 로컬 파일 MP3(${bitrateHeader}kbps)로 교체되었습니다.`);
  };

  // Download decrypted MP3 file directly to device disk for offline listening
  const handleDownloadMp3File = async (track: TrackMetadata) => {
    const blob = await cryptoVault.loadDecryptedAudioBlob(track.id);
    if (!blob) {
      showTempBanner('오프라인 MP3 파일을 불러오지 못했습니다.');
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${track.title.replace(/[^\w가-힣\s-]/g, '_')}.mp3`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showTempBanner(`"${track.title}.mp3" 파일 다운로드가 시작되었습니다.`);
  };

  const handleDownloadOfflinePlaylistBundle = async (
    playlist: CustomPlaylist,
    plTracks: TrackMetadata[],
  ) => {
    for (const t of plTracks) {
      await handleDownloadMp3File(t);
      await new Promise((r) => window.setTimeout(r, 200));
    }
    showTempBanner(`"${playlist.name}" 수록 ${plTracks.length}곡 MP3 저장 요청 완료.`);
  };

  const handleDeleteTrackFromVault = async (trackId: string) => {
    const target = trackMap.get(trackId);
    if (currentTrackId === trackId && audioRef.current) {
      audioRef.current.pause();
      setCurrentTrackId(null);
      setCurrentTime(0);
      setDuration(0);
      setLyricsOpen(false);
    }

    await cryptoVault.deleteAudio(trackId);
    const nextTracks = tracksRef.current.filter((t) => t.id !== trackId);
    const nextPlaylists = playlistsRef.current.map((p) => ({
      ...p,
      trackIds: p.trackIds.filter((id) => id !== trackId),
      dislikedTrackIds: p.dislikedTrackIds.filter((id) => id !== trackId),
      seedTrackIds: p.seedTrackIds?.filter((id) => id !== trackId),
    }));

    tracksRef.current = nextTracks;
    playlistsRef.current = nextPlaylists;
    await Promise.all([
      cryptoVault.saveTracks(nextTracks),
      cryptoVault.savePlaylists(nextPlaylists),
    ]);
    setTracks(nextTracks);
    setPlaylists(nextPlaylists);
    setQueueTrackIds((prev) => prev.filter((id) => id !== trackId));
    await refreshSecurityInfo();
    if (target) {
      showTempBanner(`"${target.title}" 곡이 보관함에서 삭제되었습니다.`);
    }
  };

  // Upgrade any old 20s/30s highlight, synth, or lower-bitrate tracks into 320kbps full-length original songs
  const upgradeStaleTracksIfNeeded = async (
    targets: TrackMetadata[],
  ): Promise<{updatedAllTracks: TrackMetadata[]; upgradedMap: Map<string, TrackMetadata>}> => {
    const staleOnes = targets.filter(
      (t) =>
        t.platform !== 'local_file' &&
        (t.audioOrigin === 'ambient-synth' ||
          t.audioOrigin === 'catalog-preview' ||
          t.durationSec < 75 ||
          t.bitrateKbps < 320),
    );
    const upgradedMap = new Map<string, TrackMetadata>();
    if (staleOnes.length === 0) {
      return {updatedAllTracks: tracksRef.current, upgradedMap};
    }

    for (const t of staleOnes) {
      try {
        const resp = await fetch('/api/extract-mp3', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            title: t.title,
            artist: t.artist,
            album: t.album,
            platform: t.platform,
            sourceUrl: t.sourceUrl,
            artworkUrl: t.artworkUrl,
            durationSec: Math.max(t.durationSec, 180),
            videoId: t.videoId,
          }),
        });
        if (!resp.ok) continue;
        const durationHeader = Number(resp.headers.get('X-Audio-Duration') || 180);
        const bitrateHeader = Number(resp.headers.get('X-Audio-Bitrate') || 320);
        const mp3Buffer = await resp.arrayBuffer();
        await cryptoVault.saveEncryptedAudio(t.id, mp3Buffer);
        upgradedMap.set(t.id, {
          ...t,
          durationSec: durationHeader,
          bitrateKbps: bitrateHeader,
          fileSizeBytes: mp3Buffer.byteLength,
          audioOrigin: 'direct-stream',
          offlineCached: true,
        });
      } catch {
        // keep existing track if upgrade fails
      }
    }

    if (upgradedMap.size === 0) {
      return {updatedAllTracks: tracksRef.current, upgradedMap};
    }

    const updatedAllTracks = tracksRef.current.map((t) => upgradedMap.get(t.id) || t);
    tracksRef.current = updatedAllTracks;
    await cryptoVault.saveTracks(updatedAllTracks);
    setTracks(updatedAllTracks);
    return {updatedAllTracks, upgradedMap};
  };

  const handleUpgradeAllToMaxQuality = async () => {
    if (upgradingQuality) return;
    const targets = tracksRef.current.filter(
      (t) => !t.playlistOnly && t.platform !== 'local_file' && t.bitrateKbps < 320,
    );
    if (targets.length === 0) {
      showTempBanner('모든 곡이 이미 최상 음질(320kbps)로 저장되어 있습니다.');
      return;
    }
    setUpgradingQuality(true);
    try {
      const {upgradedMap} = await upgradeStaleTracksIfNeeded(targets);
      await refreshSecurityInfo();
      if (upgradedMap.size > 0) {
        showTempBanner(`${upgradedMap.size}곡을 320kbps · 48kHz 최상 음질 MP3로 업그레이드했습니다.`);
      } else {
        showTempBanner('음질 업그레이드 가능한 외부 스트림을 찾지 못했습니다.');
      }
    } finally {
      setUpgradingQuality(false);
    }
  };

  // Batch extract & AES-GCM encrypt recommended search candidates (keeps playlist-only songs out of MP3 Vault)
  const saveExtractedCandidatesToVault = async (
    candidates: SearchCandidate[],
    onProgress?: (done: number, total: number) => void,
    options?: {playlistOnly?: boolean; baseTracks?: TrackMetadata[]},
  ): Promise<TrackMetadata[]> => {
    const isPlaylistOnly = options?.playlistOnly ?? true;
    const baseTracks = options?.baseTracks ?? tracksRef.current;
    const existingByVideoId = new Map<string, TrackMetadata>();
    const existingByUrl = new Map<string, TrackMetadata>();
    for (const t of baseTracks) {
      // Only reuse tracks that already have a real full-length audio stream (>= 75s)
      const isFullRealAudio =
        t.audioOrigin !== 'ambient-synth' &&
        t.audioOrigin !== 'catalog-preview' &&
        t.durationSec >= 75;
      if (!isFullRealAudio) continue;
      if (t.videoId) existingByVideoId.set(t.videoId, t);
      existingByUrl.set(t.sourceUrl, t);
    }

    const resolvedTracks: TrackMetadata[] = [];
    const newTracks: TrackMetadata[] = [];
    const promotedTracksMap = new Map<string, TrackMetadata>();
    const newHistoryEntries: LinkHistoryEntry[] = [];
    let completed = 0;
    const total = candidates.length;

    const processOne = async (cand: SearchCandidate): Promise<TrackMetadata | null> => {
      const existing =
        (cand.videoId && existingByVideoId.get(cand.videoId)) ||
        existingByUrl.get(cand.externalUrl);
      if (existing) {
        let resolvedExisting = existing;
        if (!isPlaylistOnly && existing.playlistOnly) {
          resolvedExisting = {...existing, playlistOnly: false};
          promotedTracksMap.set(existing.id, resolvedExisting);
          newHistoryEntries.push({
            id: crypto.randomUUID(),
            url: resolvedExisting.sourceUrl,
            title: resolvedExisting.title,
            artist: resolvedExisting.artist,
            platform: resolvedExisting.platform,
            artworkUrl: resolvedExisting.artworkUrl,
            trackId: resolvedExisting.id,
            createdAt: Date.now(),
          });
        }
        completed++;
        onProgress?.(completed, total);
        return resolvedExisting;
      }

      try {
        const resp = await fetch('/api/extract-mp3', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            title: cand.title,
            artist: cand.artist,
            album: cand.album,
            platform: cand.platform,
            sourceUrl: cand.externalUrl,
            artworkUrl: cand.artworkUrl,
            durationSec: cand.durationSec || 180,
            videoId: cand.videoId,
            directStreamUrl: cand.directStreamUrl,
          }),
        });
        if (!resp.ok) return null;

        const originHeader = (resp.headers.get('X-Audio-Origin') || 'direct-stream') as AudioOrigin;
        const durationHeader = Number(resp.headers.get('X-Audio-Duration') || cand.durationSec || 180);
        const bitrateHeader = Number(resp.headers.get('X-Audio-Bitrate') || 320);
        const mp3Buffer = await resp.arrayBuffer();

        const trackId = crypto.randomUUID();
        await cryptoVault.saveEncryptedAudio(trackId, mp3Buffer);

        const created: TrackMetadata = {
          id: trackId,
          title: cand.title,
          artist: cand.artist,
          album: cand.album || 'Music 추천',
          platform: cand.platform,
          sourceUrl: cand.externalUrl,
          artworkUrl: cand.artworkUrl || pickStudioCover(cand.title),
          durationSec: durationHeader,
          bitrateKbps: bitrateHeader,
          fileSizeBytes: mp3Buffer.byteLength,
          audioOrigin: originHeader,
          videoId: cand.videoId,
          addedAt: Date.now(),
          offlineCached: true,
          playlistOnly: isPlaylistOnly,
        };
        newTracks.push(created);
        if (!isPlaylistOnly) {
          newHistoryEntries.push({
            id: crypto.randomUUID(),
            url: created.sourceUrl,
            title: created.title,
            artist: created.artist,
            platform: created.platform,
            artworkUrl: created.artworkUrl,
            trackId: created.id,
            createdAt: Date.now(),
          });
        }
        return created;
      } catch {
        return null;
      } finally {
        completed++;
        onProgress?.(completed, total);
      }
    };

    // Process in batches of 5 for <=10s fast parallel extraction
    for (let i = 0; i < candidates.length; i += 5) {
      const slice = candidates.slice(i, i + 5);
      const batchRes = await Promise.all(slice.map((c) => processOne(c)));
      for (const item of batchRes) {
        if (item) resolvedTracks.push(item);
      }
    }

    if (newTracks.length > 0 || promotedTracksMap.size > 0) {
      const latestTracks = tracksRef.current.map((t) => promotedTracksMap.get(t.id) || t);
      const existingIds = new Set(latestTracks.map((t) => t.id));
      const dedupedNew = newTracks.filter((t) => !existingIds.has(t.id));
      const nextTracks = [...dedupedNew, ...latestTracks];
      const nextHistory =
        newHistoryEntries.length > 0
          ? [...newHistoryEntries, ...historyRef.current].slice(0, 120)
          : historyRef.current;
      tracksRef.current = nextTracks;
      historyRef.current = nextHistory;
      await Promise.all([
        cryptoVault.saveTracks(nextTracks),
        ...(newHistoryEntries.length > 0 ? [cryptoVault.saveHistory(nextHistory)] : []),
      ]);
      setTracks(nextTracks);
      if (newHistoryEntries.length > 0) {
        setHistory(nextHistory);
      }
      await refreshSecurityInfo();
    }

    return resolvedTracks;
  };

  // Create custom playlist (Mode 1: N similar-style tracks from seeds, Mode 2: selected existing library tracks only, Mode 3: theme_prompt with 0 saved songs needed)
  const handleCreatePlaylist = async (payload: {
    name: string;
    description: string;
    creationMode: PlaylistCreationMode;
    themePrompt?: string;
    includeSeedTracks: boolean;
    recommendCount: number;
    strategy: CurationStrategy;
    coverUrl: string;
    selectedTrackIds: string[];
    stayOnCurrentTab?: boolean;
  }): Promise<CustomPlaylist | undefined> => {
    const targetCount = Math.min(30, Math.max(1, Math.round(payload.recommendCount) || 10));

    if (payload.creationMode === 'theme_prompt') {
      const cleanTheme = (payload.themePrompt || '').trim();
      if (!cleanTheme) {
        throw new Error('원하는 플레이리스트 테마를 입력해 주세요.');
      }
      try {
        setPlaylistCreatingStatus(`"${cleanTheme}" 테마에 어울리는 실제 노래 ${targetCount}곡을 찾는 중...`);
        const recResp = await fetch('/api/recommend-by-theme', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            theme: cleanTheme,
            count: targetCount,
          }),
        });
        const recData = (await recResp.json().catch(() => ({}))) as {
          items?: SearchCandidate[];
          error?: string;
        };
        if (!recResp.ok) {
          throw new Error(recData.error || '입력하신 테마에 맞는 노래를 찾지 못했습니다.');
        }

        const candidates = Array.isArray(recData.items) ? recData.items : [];
        if (candidates.length === 0) {
          throw new Error(`"${cleanTheme}" 테마에 맞는 정식 음원을 충분히 찾지 못했습니다. 다른 표현으로 다시 시도해 주세요.`);
        }

        const fastBatch = candidates.slice(0, Math.min(5, candidates.length));
        const backgroundBatch = candidates.slice(fastBatch.length);

        setPlaylistCreatingStatus(
          `"${cleanTheme}" 테마 빠른 재생 준비 중 (0/${fastBatch.length})`,
        );
        const recommendedTracks = await saveExtractedCandidatesToVault(
          fastBatch,
          (done, total) => {
            setPlaylistCreatingStatus(
              `"${cleanTheme}" 테마 빠른 재생 준비 중 (${done}/${total})`,
            );
          },
          {playlistOnly: true, baseTracks: tracksRef.current},
        );

        if (recommendedTracks.length === 0) {
          throw new Error('테마 맞춤 추천 곡들의 정식 음원을 변환하는 데 실패했습니다.');
        }

        const arranged = composeCustomPlaylist(recommendedTracks, payload.strategy);
        const newPlaylist: CustomPlaylist = {
          id: crypto.randomUUID(),
          name: payload.name,
          description: payload.description,
          creationMode: 'theme_prompt',
          themePrompt: cleanTheme,
          strategy: payload.strategy,
          coverUrl: payload.coverUrl,
          trackIds: arranged.map((t) => t.id),
          recommendedCount: targetCount,
          dislikedTrackIds: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          syncedPlatforms: [],
        };

        const nextPlaylists = [newPlaylist, ...playlistsRef.current];
        playlistsRef.current = nextPlaylists;
        await cryptoVault.savePlaylists(nextPlaylists);
        setPlaylists(nextPlaylists);
        setActivePlaylistId(newPlaylist.id);
        if (!payload.stayOnCurrentTab) {
          setActiveTab('playlists');
        }
        await refreshSecurityInfo();

        if (backgroundBatch.length > 0) {
          showTempBanner(
            `"${cleanTheme}" 테마 ${recommendedTracks.length}곡으로 즉시 시작! 나머지 ${backgroundBatch.length}곡은 백그라운드에서 추가됩니다.`,
          );
          void (async () => {
            try {
              const extraTracks = await saveExtractedCandidatesToVault(
                backgroundBatch,
                undefined,
                {playlistOnly: true, baseTracks: tracksRef.current},
              );
              if (extraTracks.length === 0) return;
              const currentPl = playlistsRef.current.find((p) => p.id === newPlaylist.id);
              if (!currentPl) return;
              const disliked = new Set(currentPl.dislikedTrackIds);
              const existingSet = new Set(currentPl.trackIds);
              const additions = extraTracks
                .map((t) => t.id)
                .filter((id) => !existingSet.has(id) && !disliked.has(id));
              if (additions.length === 0) return;
              const updatedList = playlistsRef.current.map((p) =>
                p.id === newPlaylist.id
                  ? {...p, trackIds: [...p.trackIds, ...additions], updatedAt: Date.now()}
                  : p,
              );
              playlistsRef.current = updatedList;
              await cryptoVault.savePlaylists(updatedList);
              setPlaylists(updatedList);
              setQueueTrackIds((prev) => {
                if (!prev.some((id) => existingSet.has(id))) return prev;
                const next = [...prev];
                for (const id of additions) {
                  if (!next.includes(id)) next.push(id);
                }
                return next;
              });
            } catch {
              // ignore background failure; initial fast batch is already playable
            }
          })();
        } else {
          showTempBanner(
            `"${cleanTheme}" 테마 맞춤 ${recommendedTracks.length}곡으로 "${newPlaylist.name}" 플레이리스트를 만들었습니다.`,
          );
        }
        return newPlaylist;
      } finally {
        setPlaylistCreatingStatus(null);
      }
    }

    const selectedTracks = payload.selectedTrackIds
      .map((id) => trackMap.get(id))
      .filter((t): t is TrackMetadata => Boolean(t));

    if (selectedTracks.length === 0) {
      throw new Error('선택된 곡이 없습니다.');
    }

    if (payload.creationMode === 'library_only') {
      setPlaylistCreatingStatus('선택한 곡들의 전체 원곡 음원 상태를 확인하는 중...');
      try {
        const {upgradedMap} = await upgradeStaleTracksIfNeeded(selectedTracks);
        const finalSelected = selectedTracks.map((t) => upgradedMap.get(t.id) || t);
        const arranged = composeCustomPlaylist(finalSelected, payload.strategy);
        const newPlaylist: CustomPlaylist = {
          id: crypto.randomUUID(),
          name: payload.name,
          description: payload.description,
          creationMode: 'library_only',
          strategy: payload.strategy,
          coverUrl: payload.coverUrl,
          trackIds: arranged.map((t) => t.id),
          dislikedTrackIds: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          syncedPlatforms: [],
        };

        const nextPlaylists = [newPlaylist, ...playlistsRef.current];
        playlistsRef.current = nextPlaylists;
        await cryptoVault.savePlaylists(nextPlaylists);
        setPlaylists(nextPlaylists);
        setActivePlaylistId(newPlaylist.id);
        setActiveTab('playlists');
        await refreshSecurityInfo();
        showTempBanner(`기존 보관 곡 ${arranged.length}곡으로 "${newPlaylist.name}" 플레이리스트를 만들었습니다.`);
      } finally {
        setPlaylistCreatingStatus(null);
      }
      return;
    }

    // Mode 1: similar_expand — discover user-chosen N similar songs based on seeds
    try {
      setPlaylistCreatingStatus(`선택한 기준 곡의 스타일을 분석하고 유사한 ${targetCount}곡을 찾는 중...`);
      const {updatedAllTracks, upgradedMap} = payload.includeSeedTracks
        ? await upgradeStaleTracksIfNeeded(selectedTracks)
        : {updatedAllTracks: tracksRef.current, upgradedMap: new Map<string, TrackMetadata>()};
      const resolvedSeeds = selectedTracks.map((t) => upgradedMap.get(t.id) || t);

      const recResp = await fetch('/api/recommend-similar', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          seeds: resolvedSeeds.map((t) => ({
            title: t.title,
            artist: t.artist,
            videoId: t.videoId,
          })),
          excludeVideoIds: resolvedSeeds.map((t) => t.videoId).filter(Boolean),
          excludeTitles: resolvedSeeds.map((t) => t.title),
          count: targetCount,
        }),
      });

      const recData = (await recResp.json().catch(() => ({}))) as {
        items?: SearchCandidate[];
        error?: string;
      };
      if (!recResp.ok) {
        throw new Error(recData.error || '비슷한 스타일 곡을 찾지 못했습니다.');
      }

      const candidates = Array.isArray(recData.items) ? recData.items : [];
      if (candidates.length === 0) {
        throw new Error('선택한 곡과 비슷한 노래를 충분히 찾지 못했습니다. 다른 곡을 기준으로 시도해 주세요.');
      }

      const fastBatch = candidates.slice(0, Math.min(5, candidates.length));
      const backgroundBatch = candidates.slice(fastBatch.length);

      setPlaylistCreatingStatus(
        `비슷한 스타일 빠른 재생 준비 중 (0/${fastBatch.length})`,
      );
      const recommendedTracks = await saveExtractedCandidatesToVault(
        fastBatch,
        (done, total) => {
          setPlaylistCreatingStatus(
            `비슷한 스타일 빠른 재생 준비 중 (${done}/${total})`,
          );
        },
        {playlistOnly: true, baseTracks: updatedAllTracks},
      );

      if (recommendedTracks.length === 0) {
        throw new Error('정식 전체 음원이 확인된 추천 곡을 변환하는 데 실패했습니다.');
      }

      const combinedMap = new Map<string, TrackMetadata>();
      if (payload.includeSeedTracks) {
        for (const s of resolvedSeeds) combinedMap.set(s.id, s);
      }
      for (const r of recommendedTracks) combinedMap.set(r.id, r);

      const arranged = composeCustomPlaylist(Array.from(combinedMap.values()), payload.strategy);
      const newPlaylist: CustomPlaylist = {
        id: crypto.randomUUID(),
        name: payload.name,
        description: payload.description,
        creationMode: 'similar_expand',
        strategy: payload.strategy,
        coverUrl: payload.coverUrl,
        trackIds: arranged.map((t) => t.id),
        seedTrackIds: selectedTracks.map((t) => t.id),
        recommendedCount: targetCount,
        dislikedTrackIds: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        syncedPlatforms: [],
      };

      const nextPlaylists = [newPlaylist, ...playlistsRef.current];
      playlistsRef.current = nextPlaylists;
      await cryptoVault.savePlaylists(nextPlaylists);
      setPlaylists(nextPlaylists);
      setActivePlaylistId(newPlaylist.id);
      setActiveTab('playlists');
      await refreshSecurityInfo();

      if (backgroundBatch.length > 0) {
        showTempBanner(
          `비슷한 ${recommendedTracks.length}곡으로 즉시 재생 준비 완료! 나머지 ${backgroundBatch.length}곡은 백그라운드에서 추가됩니다.`,
        );
        void (async () => {
          try {
            const extraTracks = await saveExtractedCandidatesToVault(
              backgroundBatch,
              undefined,
              {playlistOnly: true, baseTracks: tracksRef.current},
            );
            if (extraTracks.length === 0) return;
            const currentPl = playlistsRef.current.find((p) => p.id === newPlaylist.id);
            if (!currentPl) return;
            const disliked = new Set(currentPl.dislikedTrackIds);
            const existingSet = new Set(currentPl.trackIds);
            const additions = extraTracks
              .map((t) => t.id)
              .filter((id) => !existingSet.has(id) && !disliked.has(id));
            if (additions.length === 0) return;
            const updatedList = playlistsRef.current.map((p) =>
              p.id === newPlaylist.id
                ? {...p, trackIds: [...p.trackIds, ...additions], updatedAt: Date.now()}
                : p,
            );
            playlistsRef.current = updatedList;
            await cryptoVault.savePlaylists(updatedList);
            setPlaylists(updatedList);
            setQueueTrackIds((prev) => {
              if (!prev.some((id) => existingSet.has(id))) return prev;
              const next = [...prev];
              for (const id of additions) {
                if (!next.includes(id)) next.push(id);
              }
              return next;
            });
          } catch {
            // ignore background failure; initial fast batch is already playable
          }
        })();
      } else {
        showTempBanner(
          `실제 전체 음원 ${recommendedTracks.length}곡으로 "${newPlaylist.name}" 플레이리스트를 만들었습니다 (MP3 보관함 미추가).`,
        );
      }
    } finally {
      setPlaylistCreatingStatus(null);
    }
  };

  // Swipe-to-delete track inside custom playlist
  const handleSwipeRemoveFromPlaylist = async (playlistId: string, trackId: string) => {
    const currentPlaylists = playlistsRef.current;
    const pl = currentPlaylists.find((p) => p.id === playlistId);
    const tr = trackMap.get(trackId);
    if (!pl || !tr) return;

    const index = pl.trackIds.indexOf(trackId);
    const nextPlaylists = currentPlaylists.map((p) => {
      if (p.id !== playlistId) return p;
      return {
        ...p,
        trackIds: p.trackIds.filter((id) => id !== trackId),
        dislikedTrackIds: Array.from(new Set([...p.dislikedTrackIds, trackId])),
        updatedAt: Date.now(),
      };
    });

    playlistsRef.current = nextPlaylists;
    await cryptoVault.savePlaylists(nextPlaylists);
    setPlaylists(nextPlaylists);
    setUndoToast({playlistId, track: tr, index});
  };

  const handleUndoSwipeRemove = async () => {
    if (!undoToast) return;
    const {playlistId, track, index} = undoToast;
    const nextPlaylists = playlistsRef.current.map((p) => {
      if (p.id !== playlistId) return p;
      const nextIds = [...p.trackIds];
      nextIds.splice(Math.max(0, Math.min(index, nextIds.length)), 0, track.id);
      return {
        ...p,
        trackIds: Array.from(new Set(nextIds)),
        dislikedTrackIds: p.dislikedTrackIds.filter((id) => id !== track.id),
        updatedAt: Date.now(),
      };
    });

    playlistsRef.current = nextPlaylists;
    await cryptoVault.savePlaylists(nextPlaylists);
    setPlaylists(nextPlaylists);
    setUndoToast(null);
  };

  // Refresh custom playlist against current library (discovers fresh similar/theme songs, or recomposes library_only)
  const handleRefreshPlaylist = async (playlistId: string) => {
    const target = playlistsRef.current.find((p) => p.id === playlistId);
    if (!target) return;

    if (target.creationMode === 'theme_prompt') {
      setRefreshingPlaylistId(playlistId);
      try {
        const dislikedSet = new Set(target.dislikedTrackIds);
        const currentTracks = target.trackIds
          .map((id) => trackMap.get(id))
          .filter((t): t is TrackMetadata => Boolean(t));
        const excludedTracks = [
          ...target.dislikedTrackIds.map((id) => trackMap.get(id)).filter((t): t is TrackMetadata => Boolean(t)),
          ...currentTracks,
        ];
        const themeText = (target.themePrompt || target.name).trim();

        const recResp = await fetch('/api/recommend-by-theme', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            theme: themeText,
            excludeVideoIds: excludedTracks.map((t) => t.videoId).filter(Boolean),
            excludeTitles: excludedTracks.map((t) => t.title),
            count: target.recommendedCount || 10,
          }),
        });
        const recData = (await recResp.json().catch(() => ({}))) as {
          items?: SearchCandidate[];
          error?: string;
        };
        if (!recResp.ok || !Array.isArray(recData.items) || recData.items.length === 0) {
          showTempBanner(recData.error || '새로운 테마 추천 곡을 찾지 못해 현재 목록 순서만 재구성합니다.');
          const {updatedPlaylist} = refreshPlaylistForLibrary(target, currentTracks);
          const nextPlaylists = playlistsRef.current.map((p) => (p.id === playlistId ? updatedPlaylist : p));
          playlistsRef.current = nextPlaylists;
          await cryptoVault.savePlaylists(nextPlaylists);
          setPlaylists(nextPlaylists);
          return;
        }

        const freshRecommended = await saveExtractedCandidatesToVault(
          recData.items,
          undefined,
          {playlistOnly: true, baseTracks: tracksRef.current},
        );
        if (freshRecommended.length === 0) {
          showTempBanner('새로운 테마 곡을 변환하지 못해 현재 목록 순서를 유지합니다.');
          return;
        }

        const filtered = freshRecommended.filter((r) => !dislikedSet.has(r.id));
        const arranged = composeCustomPlaylist(filtered, target.strategy);
        const updatedPlaylist: CustomPlaylist = {
          ...target,
          trackIds: arranged.map((t) => t.id),
          updatedAt: Date.now(),
        };

        const nextPlaylists = playlistsRef.current.map((p) => (p.id === playlistId ? updatedPlaylist : p));
        playlistsRef.current = nextPlaylists;
        await cryptoVault.savePlaylists(nextPlaylists);
        setPlaylists(nextPlaylists);
        showTempBanner(
          `"${themeText}" 테마 새 노래 ${arranged.length}곡으로 "${updatedPlaylist.name}" 플레이리스트를 재구성했습니다.`,
        );
      } catch {
        showTempBanner('테마 맞춤 곡을 새로 불러오는 중 오류가 발생했습니다.');
      } finally {
        setRefreshingPlaylistId(null);
      }
      return;
    }

    if (target.creationMode === 'similar_expand') {
      setRefreshingPlaylistId(playlistId);
      try {
        const dislikedSet = new Set(target.dislikedTrackIds);
        const currentTracks = target.trackIds
          .map((id) => trackMap.get(id))
          .filter((t): t is TrackMetadata => Boolean(t));
        const originalSeeds = (target.seedTrackIds || [])
          .map((id) => trackMap.get(id))
          .filter((t): t is TrackMetadata => Boolean(t))
          .filter((t) => !dislikedSet.has(t.id));

        const seeds =
          originalSeeds.length > 0
            ? originalSeeds
            : currentTracks.length > 0
              ? currentTracks.slice(0, 3)
              : vaultTracks.filter((t) => !dislikedSet.has(t.id)).slice(0, 3);

        if (seeds.length === 0) {
          showTempBanner('기준으로 삼을 곡이 없어 새로 추천할 수 없습니다. 곡을 먼저 추가해 주세요.');
          return;
        }

        const excludedTracks = [
          ...target.dislikedTrackIds.map((id) => trackMap.get(id)).filter((t): t is TrackMetadata => Boolean(t)),
          ...currentTracks,
        ];

        const recResp = await fetch('/api/recommend-similar', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            seeds: seeds.map((s) => ({title: s.title, artist: s.artist, videoId: s.videoId})),
            excludeVideoIds: excludedTracks.map((t) => t.videoId).filter(Boolean),
            excludeTitles: excludedTracks.map((t) => t.title),
            count: target.recommendedCount || 10,
          }),
        });
        const recData = (await recResp.json().catch(() => ({}))) as {
          items?: SearchCandidate[];
          error?: string;
        };
        if (!recResp.ok || !Array.isArray(recData.items) || recData.items.length === 0) {
          showTempBanner(recData.error || '새로운 유사 곡을 찾지 못해 현재 목록 순서만 재구성합니다.');
          const {updatedPlaylist} = refreshPlaylistForLibrary(target, currentTracks);
          const nextPlaylists = playlistsRef.current.map((p) => (p.id === playlistId ? updatedPlaylist : p));
          playlistsRef.current = nextPlaylists;
          await cryptoVault.savePlaylists(nextPlaylists);
          setPlaylists(nextPlaylists);
          return;
        }

        const freshRecommended = await saveExtractedCandidatesToVault(
          recData.items,
          undefined,
          {playlistOnly: true, baseTracks: tracksRef.current},
        );
        if (freshRecommended.length === 0) {
          showTempBanner('새로운 유사 곡을 변환하지 못해 현재 목록 순서를 유지합니다.');
          return;
        }

        const combinedMap = new Map<string, TrackMetadata>();
        for (const s of originalSeeds) combinedMap.set(s.id, s);
        for (const r of freshRecommended) {
          if (!dislikedSet.has(r.id)) combinedMap.set(r.id, r);
        }

        const arranged = composeCustomPlaylist(Array.from(combinedMap.values()), target.strategy);
        const updatedPlaylist: CustomPlaylist = {
          ...target,
          trackIds: arranged.map((t) => t.id),
          updatedAt: Date.now(),
        };

        const nextPlaylists = playlistsRef.current.map((p) => (p.id === playlistId ? updatedPlaylist : p));
        playlistsRef.current = nextPlaylists;
        await cryptoVault.savePlaylists(nextPlaylists);
        setPlaylists(nextPlaylists);
        showTempBanner(
          `실제 전체 음원 ${freshRecommended.length}곡으로 "${updatedPlaylist.name}" 플레이리스트를 재구성했습니다.`,
        );
      } catch {
        showTempBanner('유사 스타일 곡을 새로 불러오는 중 오류가 발생했습니다.');
      } finally {
        setRefreshingPlaylistId(null);
      }
      return;
    }

    const {updatedPlaylist, newlyAddedCount} = refreshPlaylistForLibrary(target, vaultTracks);
    const nextPlaylists = playlistsRef.current.map((p) => (p.id === playlistId ? updatedPlaylist : p));

    playlistsRef.current = nextPlaylists;
    await cryptoVault.savePlaylists(nextPlaylists);
    setPlaylists(nextPlaylists);

    if (newlyAddedCount > 0) {
      showTempBanner(
        `새로 추가된 ${newlyAddedCount}곡을 반영해 "${updatedPlaylist.name}" 플레이리스트를 재구성했습니다.`,
      );
    } else {
      showTempBanner(`현재 보관 곡 기준으로 "${updatedPlaylist.name}" 순서를 새롭게 재구성했습니다.`);
    }
  };

  // Append fixed 5 similar-style songs to an active playlist based on its existing tracks
  const handleAppendFiveSimilarTracks = async (playlistId: string) => {
    const target = playlistsRef.current.find((p) => p.id === playlistId);
    if (!target || appendingPlaylistId) return;

    const FIXED_ADD_COUNT = 5;
    setAppendingPlaylistId(playlistId);
    setAppendProgressText('기존 곡들과 비슷한 노래 5곡을 찾는 중...');

    try {
      const dislikedSet = new Set(target.dislikedTrackIds);
      const currentTracks = target.trackIds
        .map((id) => trackMap.get(id))
        .filter((t): t is TrackMetadata => Boolean(t));
      const originalSeeds = (target.seedTrackIds || [])
        .map((id) => trackMap.get(id))
        .filter((t): t is TrackMetadata => Boolean(t))
        .filter((t) => !dislikedSet.has(t.id));

      // Pick representative seeds from existing songs in this playlist (prioritizing currently playing track)
      const seedPool: TrackMetadata[] = [];
      if (currentTrack && target.trackIds.includes(currentTrack.id)) {
        seedPool.push(currentTrack);
      }
      for (const t of currentTracks) {
        if (seedPool.length >= 4) break;
        if (!seedPool.some((s) => s.id === t.id)) seedPool.push(t);
      }
      if (seedPool.length === 0) {
        for (const s of originalSeeds) {
          if (seedPool.length >= 4) break;
          seedPool.push(s);
        }
      }
      if (seedPool.length === 0) {
        for (const v of vaultTracks) {
          if (seedPool.length >= 3) break;
          if (!dislikedSet.has(v.id)) seedPool.push(v);
        }
      }

      if (seedPool.length === 0 && !target.themePrompt) {
        showTempBanner('기준으로 삼을 기존 곡이 없습니다. 먼저 곡을 추가해 주세요.');
        return;
      }

      const excludedTracks = [
        ...currentTracks,
        ...target.dislikedTrackIds
          .map((id) => trackMap.get(id))
          .filter((t): t is TrackMetadata => Boolean(t)),
      ];

      const recResp =
        seedPool.length > 0
          ? await fetch('/api/recommend-similar', {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({
                seeds: seedPool.map((s) => ({title: s.title, artist: s.artist, videoId: s.videoId})),
                excludeVideoIds: excludedTracks.map((t) => t.videoId).filter(Boolean),
                excludeTitles: excludedTracks.map((t) => t.title),
                count: FIXED_ADD_COUNT + 3,
              }),
            })
          : await fetch('/api/recommend-by-theme', {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({
                theme: target.themePrompt || target.name,
                excludeVideoIds: excludedTracks.map((t) => t.videoId).filter(Boolean),
                excludeTitles: excludedTracks.map((t) => t.title),
                count: FIXED_ADD_COUNT + 3,
              }),
            });

      const recData = (await recResp.json().catch(() => ({}))) as {
        items?: SearchCandidate[];
        error?: string;
      };
      if (!recResp.ok || !Array.isArray(recData.items) || recData.items.length === 0) {
        throw new Error(recData.error || '기존 곡들과 비슷한 새로운 노래를 찾지 못했습니다.');
      }

      const existingIds = new Set(target.trackIds);
      const primarySlice = recData.items.slice(0, FIXED_ADD_COUNT);
      setAppendProgressText(`비슷한 스타일 ${FIXED_ADD_COUNT}곡 변환 중 (0/${FIXED_ADD_COUNT})`);

      let collected = (
        await saveExtractedCandidatesToVault(
          primarySlice,
          (done, total) => {
            setAppendProgressText(`비슷한 스타일 ${total}곡 변환 중 (${done}/${total})`);
          },
          {playlistOnly: true, baseTracks: tracksRef.current},
        )
      ).filter((t) => !existingIds.has(t.id));

      // Top up from backup candidates if any primary candidate failed extraction so we hit 5 tracks
      if (collected.length < FIXED_ADD_COUNT && recData.items.length > FIXED_ADD_COUNT) {
        const needed = FIXED_ADD_COUNT - collected.length;
        const backupSlice = recData.items.slice(FIXED_ADD_COUNT, FIXED_ADD_COUNT + needed + 2);
        const extras = await saveExtractedCandidatesToVault(backupSlice, undefined, {
          playlistOnly: true,
          baseTracks: tracksRef.current,
        });
        for (const ex of extras) {
          if (collected.length >= FIXED_ADD_COUNT) break;
          if (!existingIds.has(ex.id) && !collected.some((c) => c.id === ex.id)) {
            collected.push(ex);
          }
        }
      }

      const finalFive = collected.slice(0, FIXED_ADD_COUNT);
      if (finalFive.length === 0) {
        throw new Error('새로운 유사 곡 음원을 변환하는 데 실패했습니다.');
      }

      const addedIds = finalFive.map((t) => t.id);
      const currentPlaylistsSnapshot = playlistsRef.current;
      const latestTarget = currentPlaylistsSnapshot.find((p) => p.id === playlistId) || target;
      const updatedPlaylistName = latestTarget.name;
      const nextPlaylistsSnapshot = currentPlaylistsSnapshot.map((p) => {
        if (p.id !== playlistId) return p;
        const merged = [...p.trackIds];
        for (const id of addedIds) {
          if (!merged.includes(id)) merged.push(id);
        }
        return {
          ...p,
          trackIds: merged,
          updatedAt: Date.now(),
        };
      });

      playlistsRef.current = nextPlaylistsSnapshot;
      await cryptoVault.savePlaylists(nextPlaylistsSnapshot);
      setPlaylists(nextPlaylistsSnapshot);

      // If currently listening to this playlist, seamlessly append the 5 new songs to the active queue
      if (
        (currentTrackId && target.trackIds.includes(currentTrackId)) ||
        queueTrackIds.some((id) => target.trackIds.includes(id))
      ) {
        setQueueTrackIds((prev) => {
          const next = [...prev];
          for (const id of addedIds) {
            if (!next.includes(id)) next.push(id);
          }
          return next;
        });
      }

      showTempBanner(
        `기존 곡들과 비슷한 ${finalFive.length}곡을 "${updatedPlaylistName}" 플레이리스트에 추가했습니다.`,
      );
    } catch (err) {
      showTempBanner(
        err instanceof Error ? err.message : '비슷한 곡을 추가하는 중 오류가 발생했습니다.',
      );
    } finally {
      setAppendingPlaylistId(null);
      setAppendProgressText(null);
    }
  };

  const handleDeletePlaylist = async (playlistId: string) => {
    const nextPlaylists = playlistsRef.current.filter((p) => p.id !== playlistId);
    const stillReferencedIds = new Set(nextPlaylists.flatMap((p) => p.trackIds));
    const currentAllTracks = tracksRef.current;
    const orphanedPlaylistTracks = currentAllTracks.filter(
      (t) => t.playlistOnly && !stillReferencedIds.has(t.id),
    );

    playlistsRef.current = nextPlaylists;
    if (orphanedPlaylistTracks.length > 0) {
      const orphanIds = new Set(orphanedPlaylistTracks.map((o) => o.id));
      for (const orphan of orphanedPlaylistTracks) {
        if (currentTrackId === orphan.id && audioRef.current) {
          audioRef.current.pause();
          setCurrentTrackId(null);
          setCurrentTime(0);
          setDuration(0);
          setLyricsOpen(false);
        }
        await cryptoVault.deleteAudio(orphan.id);
      }
      const nextTracks = currentAllTracks.filter(
        (t) => !t.playlistOnly || stillReferencedIds.has(t.id),
      );
      tracksRef.current = nextTracks;
      await Promise.all([
        cryptoVault.savePlaylists(nextPlaylists),
        cryptoVault.saveTracks(nextTracks),
      ]);
      setTracks(nextTracks);
      setQueueTrackIds((prev) => prev.filter((id) => !orphanIds.has(id)));
    } else {
      await cryptoVault.savePlaylists(nextPlaylists);
    }

    setPlaylists(nextPlaylists);
    if (activePlaylistId === playlistId) {
      setActivePlaylistId(nextPlaylists[0]?.id || null);
    }
    await refreshSecurityInfo();
  };

  const handleRecordPlatformSync = async (
    playlistId: string,
    platform: 'youtube' | 'spotify' | 'melon',
    externalUrl?: string,
  ) => {
    const nextPlaylists = playlistsRef.current.map((p) => {
      if (p.id !== playlistId) return p;
      const filtered = p.syncedPlatforms.filter((s) => s.platform !== platform);
      return {
        ...p,
        syncedPlatforms: [
          ...filtered,
          {platform, externalUrl, syncedAt: Date.now()},
        ],
      };
    });
    playlistsRef.current = nextPlaylists;
    await cryptoVault.savePlaylists(nextPlaylists);
    setPlaylists(nextPlaylists);
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlockError('');
    const ok = await cryptoVault.unlockWithPasscode(unlockPasscode);
    if (!ok) {
      setUnlockError('암호가 올바르지 않습니다. 다시 확인해 주세요.');
      return;
    }
    setUnlockPasscode('');
    setVaultLocked(false);
    await loadVaultData();
  };

  const activePlaylist = useMemo(
    () => playlists.find((p) => p.id === activePlaylistId) || playlists[0] || null,
    [playlists, activePlaylistId],
  );

  const activePlaylistTracks = useMemo(() => {
    if (!activePlaylist) return [];
    return activePlaylist.trackIds
      .map((id) => trackMap.get(id))
      .filter((t): t is TrackMetadata => Boolean(t));
  }, [activePlaylist, trackMap]);

  const filteredVaultTracks = useMemo(() => {
    const q = vaultFilter.trim().toLowerCase();
    return vaultTracks.filter((t) => {
      if (vaultPlatformFilter !== 'all' && t.platform !== vaultPlatformFilter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
      );
    });
  }, [vaultTracks, vaultFilter, vaultPlatformFilter]);

  const existingSourceUrls = useMemo(() => new Set(vaultTracks.map((t) => t.sourceUrl)), [vaultTracks]);
  const currentTrack = currentTrackId ? trackMap.get(currentTrackId) || null : null;

  const queueTracks = useMemo(
    () => queueTrackIds.map((id) => trackMap.get(id)).filter((t): t is TrackMetadata => Boolean(t)),
    [queueTrackIds, trackMap],
  );

  const fetchLyricsForTrack = useCallback(
    async (targetTrack: TrackMetadata, manualQuery?: string) => {
      setLyricsLoading(true);
      setLyricsError('');
      try {
        const loadedAudioDur =
          targetTrack.id === currentTrackIdRef.current &&
          audioRef.current?.duration &&
          Number.isFinite(audioRef.current.duration) &&
          audioRef.current.duration > 10
            ? audioRef.current.duration
            : targetTrack.durationSec || 0;
        const params = new URLSearchParams({
          title: targetTrack.title,
          artist: targetTrack.artist,
          durationSec: String(Math.round(loadedAudioDur)),
        });
        if (manualQuery && manualQuery.trim()) {
          params.set('q', manualQuery.trim());
        }
        const resp = await fetch(`/api/lyrics?${params.toString()}`);
        if (!resp.ok) {
          throw new Error('가사 서버에서 응답을 받지 못했습니다.');
        }
        const data = await resp.json();
        const candidates = Array.isArray(data.candidates)
          ? (data.candidates as LyricCandidateOption[])
          : [];
        setLyricsCandidatesMap((prev) => ({
          ...prev,
          [targetTrack.id]: candidates,
        }));

        if (data.found) {
          const nextLyrics: TrackLyrics = {
            synced: Boolean(data.synced),
            lines: Array.isArray(data.lines) ? data.lines : [],
            plainText: typeof data.plainText === 'string' ? data.plainText : '',
            source: typeof data.source === 'string' ? data.source : 'LRCLIB',
            matchedTitle: data.matchedTitle,
            matchedArtist: data.matchedArtist,
            matchedDuration: Number(data.matchedDuration) || undefined,
            instrumental: Boolean(data.instrumental),
            fetchedAt: Number(data.fetchedAt) || Date.now(),
            syncVersion: 2,
          };
          const nextTracks = tracksRef.current.map((t) =>
            t.id === targetTrack.id ? {...t, lyrics: nextLyrics} : t,
          );
          tracksRef.current = nextTracks;
          setTracks(nextTracks);
          await cryptoVault.saveTracks(nextTracks);
        } else if (manualQuery) {
          const nextTracks = tracksRef.current.map((t) =>
            t.id === targetTrack.id ? {...t, lyrics: undefined} : t,
          );
          tracksRef.current = nextTracks;
          setTracks(nextTracks);
        }
      } catch (err) {
        setLyricsError(
          err instanceof Error ? err.message : '가사를 불러오는 중 오류가 발생했습니다.',
        );
      } finally {
        setLyricsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!lyricsOpen || !currentTrack) return;
    setLyricsError('');
    if (currentTrack.lyrics && (currentTrack.lyrics.syncVersion ?? 0) >= 2) return;
    if (
      currentTrack.id === currentTrackId &&
      audioRef.current?.src &&
      !(Number.isFinite(duration) && duration > 0)
    ) {
      return;
    }
    if (lyricsFetchedTrackIdsRef.current.has(currentTrack.id)) return;
    lyricsFetchedTrackIdsRef.current.add(currentTrack.id);
    void fetchLyricsForTrack(currentTrack);
  }, [lyricsOpen, currentTrack, currentTrackId, duration, fetchLyricsForTrack]);

  const handleSelectLyricCandidate = useCallback(
    async (trackId: string, candidate: LyricCandidateOption) => {
      const nextLyrics: TrackLyrics = {
        synced: candidate.synced,
        lines: candidate.lines,
        plainText: candidate.plainText,
        source: candidate.source,
        matchedTitle: candidate.matchedTitle,
        matchedArtist: candidate.matchedArtist,
        matchedDuration: Number(candidate.duration) || undefined,
        instrumental: candidate.instrumental,
        fetchedAt: Date.now(),
        syncVersion: 2,
      };
      const nextTracks = tracksRef.current.map((t) =>
        t.id === trackId ? {...t, lyrics: nextLyrics} : t,
      );
      tracksRef.current = nextTracks;
      setTracks(nextTracks);
      await cryptoVault.saveTracks(nextTracks);
    },
    [],
  );

  const handleUpdateLyricSync = useCallback(
    async (trackId: string, syncOffsetSec: number, syncScale: number) => {
      const nextTracks = tracksRef.current.map((t) => {
        if (t.id !== trackId || !t.lyrics) return t;
        return {
          ...t,
          lyrics: {
            ...t.lyrics,
            syncOffsetSec,
            syncScale,
            syncVersion: Math.max(2, t.lyrics.syncVersion ?? 0),
          },
        };
      });
      tracksRef.current = nextTracks;
      setTracks(nextTracks);
      await cryptoVault.saveTracks(nextTracks);
    },
    [],
  );

  if (!vaultReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9] dark:bg-[#0B0D10] text-zinc-700 dark:text-zinc-300 text-sm">
        암호화 오프라인 보관함을 초기화하는 중...
      </div>
    );
  }

  if (vaultInitError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9] dark:bg-[#0B0D10] p-4">
        <div className="w-full max-w-md rounded-2xl border border-red-500/30 bg-white dark:bg-[#12151A] p-6 space-y-4 text-center">
          <p className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            저장소 초기화 오류
          </p>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{vaultInitError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)]"
          >
            다시 시도
          </button>
        </div>
      </div>
    );
  }

  if (vaultLocked) {
    return (
      <div
        className="min-h-screen flex items-center justify-center bg-[#F6F7F9] dark:bg-[#0B0D10] p-4"
        style={customBgColor ? {backgroundColor: customBgColor} : undefined}
      >
        <div className="w-full max-w-sm rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-6 space-y-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[var(--brand-accent-soft)] text-[var(--brand-accent)] flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-zinc-900 dark:text-zinc-100">Music 잠금</h1>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                AES-256-GCM 암호화 보관함 잠금 해제
              </p>
            </div>
          </div>

          <form onSubmit={handleUnlockSubmit} className="space-y-3">
            <input
              type="password"
              value={unlockPasscode}
              onChange={(e) => setUnlockPasscode(e.target.value)}
              placeholder="보관함 암호 입력"
              autoFocus
              className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 min-h-[44px]"
            />
            {unlockError && <p className="text-xs text-red-500">{unlockError}</p>}
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-medium rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] min-h-[44px]"
            >
              <Unlock className="w-4 h-4" />
              잠금 해제
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen flex flex-col bg-[#F6F7F9] dark:bg-[#0B0D10] text-zinc-900 dark:text-zinc-100 pb-36 md:pb-24 transition-colors"
      style={customBgColor ? {backgroundColor: customBgColor} : undefined}
    >
      <OfflineIndicator />

      {/* Hidden input for replacing track MP3 with local video/audio */}
      <input
        ref={replaceInputRef}
        type="file"
        accept="video/*,audio/*,.mp4,.mov,.webm,.mkv,.m4a,.wav,.mp3,.ogg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file && replacingTrackId) {
            void handleReplaceTrackAudio(replacingTrackId, file);
          }
          setReplacingTrackId(null);
          e.target.value = '';
        }}
      />

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-zinc-200 dark:border-zinc-800/90 bg-white/90 dark:bg-[#0B0D10]/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 md:px-6 h-16 flex items-center justify-between gap-3 sm:gap-6 md:gap-8">
          {/* Zone 1: Single text brand wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('home');
            }}
            className="font-display text-lg font-bold tracking-tight text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0"
          >
            Music
          </a>

          {/* Zone 2: 5 concise single-line nav links */}
          <nav
            aria-label="주요 메뉴"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-600 dark:text-zinc-400"
          >
            {[
              {id: 'home' as const, label: '홈'},
              {id: 'playlists' as const, label: '맞춤 플레이리스트'},
              {id: 'vault' as const, label: 'MP3 보관함'},
              {id: 'add' as const, label: '링크 추가'},
              {id: 'security' as const, label: '암호화 보안'},
            ].map((item) => {
              const isActive =
                item.id === 'add'
                  ? activeTab === 'add' && addStudioMode !== 'search'
                  : activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-label={item.label}
                  title={item.label}
                  onClick={() => {
                    if (item.id === 'add') {
                      openAddStudio('link');
                    } else {
                      setActiveTab(item.id);
                    }
                  }}
                  className={`inline-flex items-center justify-center py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    item.id === 'home' ? 'px-1.5' : ''
                  } ${
                    isActive
                      ? 'border-[var(--brand-accent)] text-zinc-900 dark:text-zinc-100 font-semibold'
                      : 'border-transparent hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {item.id === 'home' ? (
                    <Home className="w-[18px] h-[18px]" aria-hidden="true" />
                  ) : (
                    item.label
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Search Icon + Primary Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openAddStudio('search')}
              aria-label="음악 검색"
              title="검색"
              className={`inline-flex items-center justify-center w-10 h-10 rounded-xl border transition-colors shrink-0 ${
                activeTab === 'add' && addStudioMode === 'search'
                  ? 'border-[var(--brand-accent)] bg-[var(--brand-accent-soft)] text-[var(--brand-accent)]'
                  : 'border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
              }`}
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                openPlaylistBuilder(vaultTracks.length === 0 ? 'theme_prompt' : 'similar_expand')
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Plus className="w-4 h-4" />
              맞춤 플레이리스트
            </button>
          </div>
        </div>
      </header>

      {/* Workspace Utility Strip (below header per Top Bar Contract) */}
      <div className="border-b border-zinc-200/80 dark:border-zinc-800/60 bg-white/50 dark:bg-[#0E1116]/60">
        <div className="max-w-7xl mx-auto px-4 md:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
            <span>보관 {vaultTracks.length}곡</span>
            <span aria-hidden="true">·</span>
            <span>플레이리스트 {playlists.length}개</span>
            <span aria-hidden="true">·</span>
            <span>AES-256-GCM 오프라인 암호화</span>
          </div>

          <div className="flex items-start gap-2">
            <PWAInstallButton />

            <button
              type="button"
              onClick={() => void handleDownloadStandaloneHtml()}
              disabled={exportingStandaloneHtml}
              title="프레임워크·빌드 없이 브라우저 더블 클릭으로 바로 실행되는 단일 index.html 내려받기"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[38px] whitespace-nowrap disabled:opacity-60"
            >
              {exportingStandaloneHtml ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              단일 index.html
            </button>

            <button
              type="button"
              onClick={() => void handleDownloadGithubBundle()}
              disabled={exportingGithubZip}
              title="index.html 단일 파일과 README만 담긴 GitHub · Vercel 즉시 배포용 ZIP 내려받기"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[38px] whitespace-nowrap disabled:opacity-60"
            >
              {exportingGithubZip ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              GitHub · Vercel ZIP
            </button>

            {securityInfo?.mode === 'passcode' && (
              <button
                type="button"
                onClick={() => {
                  cryptoVault.lock();
                  setVaultLocked(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[38px] whitespace-nowrap"
              >
                <Lock className="w-3.5 h-3.5" />
                잠금
              </button>
            )}

            {/* Theme Mode + 사용자 지정색 below */}
            <div ref={colorPopoverRef} className="relative flex flex-col items-end">
              <button
                type="button"
                onClick={() => {
                  const nextMode = theme === 'dark' ? 'light' : 'dark';
                  setTheme(nextMode);
                  setCustomBgColor(null);
                  void persistThemePreferences(nextMode, accentColor, null);
                }}
                aria-label={theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[38px] whitespace-nowrap"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                {theme === 'dark' ? '라이트 모드' : '다크 모드'}
              </button>

              <button
                type="button"
                onClick={() => setColorPickerOpen((prev) => !prev)}
                className="mt-1 inline-flex items-center gap-1.5 px-1 py-0.5 text-[11px] leading-none text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap"
              >
                <span
                  className="w-2.5 h-2.5 rounded-full border border-zinc-400/60 shrink-0"
                  style={{backgroundColor: accentColor}}
                />
                <span>사용자 지정색</span>
              </button>

              {colorPickerOpen && (
                <div
                  role="dialog"
                  aria-label="테마 색상 사용자 지정"
                  className="absolute right-0 top-full mt-2 z-50 w-72 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#14171D] shadow-2xl p-4 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      <Palette className="w-3.5 h-3.5 text-[var(--brand-accent)]" />
                      <span>테마 사용자 지정색</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setColorPickerOpen(false)}
                      aria-label="색상 선택 창 닫기"
                      className="p-1 rounded-md text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Accent Color Picker */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                      <span>포인트 테마 색상</span>
                      <span className="font-mono uppercase">{accentColor}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      <label className="relative flex items-center gap-2 flex-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#0B0D10] cursor-pointer text-xs text-zinc-700 dark:text-zinc-200">
                        <input
                          type="color"
                          value={accentColor}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            setAccentColor(val);
                            void persistThemePreferences(theme, val, customBgColor);
                          }}
                          className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent p-0"
                        />
                        <span>원하는 색상 직접 선택</span>
                      </label>
                    </div>

                    <div className="grid grid-cols-6 gap-2 pt-1">
                      {PRESET_THEME_COLORS.map((preset) => (
                        <button
                          key={preset.hex}
                          type="button"
                          title={preset.name}
                          aria-label={preset.name}
                          onClick={() => {
                            setAccentColor(preset.hex);
                            void persistThemePreferences(theme, preset.hex, customBgColor);
                          }}
                          className={`h-7 rounded-lg border transition-transform ${
                            accentColor.toUpperCase() === preset.hex
                              ? 'border-zinc-900 dark:border-white scale-105'
                              : 'border-transparent opacity-85 hover:opacity-100'
                          }`}
                          style={{backgroundColor: preset.hex}}
                        />
                      ))}
                    </div>
                  </div>

                  {/* Optional Custom Background Color */}
                  <div className="space-y-2 pt-3 border-t border-zinc-200 dark:border-zinc-800">
                    <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                      <span>배경 색상 지정 (선택)</span>
                      {customBgColor && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomBgColor(null);
                            void persistThemePreferences(theme, accentColor, null);
                          }}
                          className="text-[11px] text-[var(--brand-accent)] hover:underline"
                        >
                          배경 초기화
                        </button>
                      )}
                    </div>

                    <label className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-[#0B0D10] cursor-pointer text-xs text-zinc-700 dark:text-zinc-200">
                      <input
                        type="color"
                        value={customBgColor || (theme === 'dark' ? '#0B0D10' : '#F6F7F9')}
                        onChange={(e) => {
                          const bgHex = e.target.value.toUpperCase();
                          const nextMode =
                            getAccessibleForeground(bgHex) === '#FFFFFF' ? 'dark' : 'light';
                          setTheme(nextMode);
                          setCustomBgColor(bgHex);
                          void persistThemePreferences(nextMode, accentColor, bgHex);
                        }}
                        className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent p-0"
                      />
                      <span>{customBgColor ? `배경 적용됨 (${customBgColor})` : '원하는 배경색 선택'}</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setAccentColor(DEFAULT_ACCENT_COLOR);
                      setCustomBgColor(null);
                      void persistThemePreferences(theme, DEFAULT_ACCENT_COLOR, null);
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    기본 테마 색으로 복원
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Main Content Viewport */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 md:px-6 py-6 space-y-6">
        {feedbackBanner && (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#14181F] px-4 py-3 text-sm text-zinc-800 dark:text-zinc-200 flex items-center justify-between gap-3">
            <span>{feedbackBanner}</span>
            <button
              type="button"
              onClick={() => setFeedbackBanner(null)}
              className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              닫기
            </button>
          </div>
        )}

        {/* TAB 0: SPOTIFY / YOUTUBE MUSIC INSPIRED HOME */}
        {activeTab === 'home' && (
          <HomeShowcase
            vaultTracks={vaultTracks}
            playlists={playlists}
            currentTrackId={currentTrackId}
            isPlaying={isPlaying}
            creatingStatus={playlistCreatingStatus}
            onDownloadStandaloneHtml={() => void handleDownloadStandaloneHtml()}
            onDownloadGithubZip={() => void handleDownloadGithubBundle()}
            downloadingStandaloneHtml={exportingStandaloneHtml}
            downloadingGithubZip={exportingGithubZip}
            onPlayTrack={(trackId, queueIds) => void playTrackById(trackId, queueIds)}
            onPlayPlaylist={(pl) => {
              setActivePlaylistId(pl.id);
              const firstValidId = pl.trackIds.find((id) => trackMap.has(id));
              if (firstValidId) {
                void playTrackById(firstValidId, pl.trackIds);
              } else {
                setActiveTab('playlists');
              }
            }}
            onOpenPlaylistTab={(playlistId) => {
              setActivePlaylistId(playlistId);
              setActiveTab('playlists');
            }}
            onOpenTab={(tab) => setActiveTab(tab)}
            onOpenAddMode={(mode) => openAddStudio(mode)}
            onOpenBuilder={(mode) => openPlaylistBuilder(mode)}
            onQuickSaveAndPlayCandidate={async (cand) => {
              const saved = await saveExtractedCandidatesToVault([cand], undefined, {
                playlistOnly: false,
                baseTracks: tracksRef.current,
              });
              if (saved[0]) {
                const fullQueue = [
                  saved[0].id,
                  ...tracksRef.current
                    .filter((t) => !t.playlistOnly && t.id !== saved[0].id)
                    .map((t) => t.id),
                ];
                await playTrackById(saved[0].id, fullQueue);
                showTempBanner(`"${saved[0].title}" MP3를 저장하고 재생을 시작했습니다.`);
              } else {
                showTempBanner(`"${cand.title}"의 정식 음원을 찾지 못했습니다. 다른 곡을 선택해 주세요.`);
              }
            }}
            onLaunchThemePlaylist={async (name, themePrompt, coverUrl) => {
              const existing = playlistsRef.current.find(
                (p) => (p.name === name || p.themePrompt === themePrompt) && p.trackIds.length > 0,
              );
              if (existing) {
                setActivePlaylistId(existing.id);
                const firstId = existing.trackIds.find((id) => trackMap.has(id)) || existing.trackIds[0];
                if (firstId) {
                  await playTrackById(firstId, existing.trackIds);
                  showTempBanner(`"${existing.name}" 플레이리스트를 재생합니다.`);
                }
                return;
              }
              try {
                const created = await handleCreatePlaylist({
                  name,
                  description: themePrompt,
                  creationMode: 'theme_prompt',
                  themePrompt,
                  includeSeedTracks: false,
                  recommendCount: 8,
                  strategy: 'balanced',
                  coverUrl,
                  selectedTrackIds: [],
                  stayOnCurrentTab: true,
                });
                if (created && created.trackIds[0]) {
                  await playTrackById(created.trackIds[0], created.trackIds);
                }
              } catch (err) {
                showTempBanner(
                  err instanceof Error ? err.message : '라디오 플레이리스트 생성에 실패했습니다.',
                );
              }
            }}
          />
        )}

        {/* TAB 1: CUSTOM PLAYLISTS (CORE FEATURE) */}
        {activeTab === 'playlists' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Sidebar: Custom Playlists List */}
            <aside className="lg:col-span-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h1 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  내 맞춤 플레이리스트
                </h1>
                <button
                  type="button"
                  onClick={() =>
                    openPlaylistBuilder(vaultTracks.length === 0 ? 'theme_prompt' : 'similar_expand')
                  }
                  className="text-xs font-medium text-[var(--brand-accent)] hover:underline whitespace-nowrap"
                >
                  + 맞춤 플리 만들기
                </button>
              </div>

              <div className={vaultTracks.length > 0 ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-1 gap-2'}>
                <button
                  type="button"
                  onClick={() => openPlaylistBuilder('theme_prompt')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] transition-colors whitespace-nowrap"
                >
                  <Wand2 className="w-3.5 h-3.5 shrink-0" />
                  테마로 바로 만들기
                </button>
                {vaultTracks.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => openPlaylistBuilder('similar_expand')}
                      className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap"
                    >
                      <Sparkles className="w-3.5 h-3.5 shrink-0 text-[var(--brand-accent)]" />
                      유사 곡 추천
                    </button>
                    <button
                      type="button"
                      onClick={() => openPlaylistBuilder('library_only')}
                      className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap"
                    >
                      <Library className="w-3.5 h-3.5 shrink-0" />
                      기존 곡만으로
                    </button>
                  </>
                )}
              </div>

              {playlists.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-800 p-6 text-center space-y-3 bg-white/60 dark:bg-[#12151A]">
                  <ListMusic className="w-7 h-7 mx-auto text-zinc-400" />
                  <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    첫 맞춤 플레이리스트를 만들어 보세요
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    아무 곡이 없어도 원하는 테마만 말하면 자동으로 찾아서 만들고, 보관 곡을 골라 추천받을 수도 있습니다.
                  </p>
                  <div className="pt-1 flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => openPlaylistBuilder('theme_prompt')}
                      className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)]"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      곡 없이 테마만으로 플리 만들기
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('add')}
                      className="w-full py-2.5 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      링크·검색으로 곡 추가하기
                    </button>
                    {vaultTracks.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => openPlaylistBuilder('similar_expand')}
                          className="w-full py-2.5 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200"
                        >
                          선택 곡 기준 비슷한 맞춤 플리 만들기
                        </button>
                        <button
                          type="button"
                          onClick={() => openPlaylistBuilder('library_only')}
                          className="w-full py-2.5 text-xs font-medium rounded-xl border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300"
                        >
                          기존 보관 {vaultTracks.length}곡만으로 만들기
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  {playlists.map((pl) => {
                    const isSelected = activePlaylist?.id === pl.id;
                    const count = pl.trackIds.filter((id) => trackMap.has(id)).length;
                    return (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => setActivePlaylistId(pl.id)}
                        className={`w-full flex items-center gap-3.5 p-3 rounded-xl border text-left transition-colors ${
                          isSelected
                            ? 'border-[var(--brand-accent)] bg-white dark:bg-[#161A22]'
                            : 'border-zinc-200 dark:border-zinc-800/80 bg-white/70 dark:bg-[#12151A] hover:border-zinc-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        <img
                          src={
                            isSafeDisplayUrl(pl.coverUrl) || pl.coverUrl.startsWith('/assets/') || pl.coverUrl.startsWith('data:')
                              ? pl.coverUrl
                              : pickStudioCover(pl.name)
                          }
                          alt={pl.name}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            if (e.currentTarget.dataset.fallbackApplied) return;
                            e.currentTarget.dataset.fallbackApplied = '1';
                            e.currentTarget.src = pickStudioCover(pl.name);
                          }}
                          className="w-12 h-12 rounded-lg object-cover shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                            {pl.name}
                          </p>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                            {count}곡 · {STRATEGY_LABELS[pl.strategy]}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Quick Link-to-Add CTA under playlist sidebar */}
              <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#12151A] p-4 space-y-2.5">
                <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                  새 노래를 따로 추가하셨나요?
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  보관함에 곡을 추가한 뒤 플레이리스트 상단의 <strong>새로고침</strong>을 누르면 현재 목록에 맞춰 새 플레이리스트를 다시 짜줍니다.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('add')}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--brand-accent)] hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  노래 더 추가하러 가기
                </button>
              </div>
            </aside>

            {/* Right Main Stage: Active Custom Playlist Studio */}
            <section className="lg:col-span-8">
              {activePlaylist ? (
                <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-5 md:p-6 space-y-6">
                  {/* Playlist Header */}
                  <div className="flex flex-col sm:flex-row gap-5 pb-6 border-b border-zinc-200 dark:border-zinc-800">
                    <img
                      src={
                        isSafeDisplayUrl(activePlaylist.coverUrl) || activePlaylist.coverUrl.startsWith('/assets/') || activePlaylist.coverUrl.startsWith('data:')
                          ? activePlaylist.coverUrl
                          : pickStudioCover(activePlaylist.name)
                      }
                      alt={activePlaylist.name}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        if (e.currentTarget.dataset.fallbackApplied) return;
                        e.currentTarget.dataset.fallbackApplied = '1';
                        e.currentTarget.src = pickStudioCover(activePlaylist.name);
                      }}
                      className="w-28 h-28 sm:w-32 sm:h-32 rounded-2xl object-cover shrink-0 border border-zinc-200 dark:border-zinc-800"
                    />
                    <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
                      <div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                          {activePlaylist.creationMode === 'theme_prompt'
                            ? '테마 맞춤 추천 플리'
                            : activePlaylist.creationMode === 'similar_expand'
                              ? '비슷한 스타일 추천 플리'
                              : '기존 보관 곡 플리'}{' '}
                          · {STRATEGY_LABELS[activePlaylist.strategy]}
                          {activePlaylist.syncedPlatforms.length > 0 &&
                            ` · ${activePlaylist.syncedPlatforms
                              .map((s) => s.platform.toUpperCase())
                              .join('/')} 연동됨`}
                        </p>
                        <h2 className="mt-1 text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 text-balance">
                          {activePlaylist.name}
                        </h2>
                        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                          {activePlaylist.description} ·{' '}
                          <span className="font-mono">{activePlaylistTracks.length}곡</span> ·{' '}
                          <span className="font-mono">
                            {formatDuration(
                              activePlaylistTracks.reduce((sum, t) => sum + t.durationSec, 0),
                            )}
                          </span>
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={activePlaylistTracks.length === 0}
                          onClick={() =>
                            void playTrackById(
                              activePlaylistTracks[0].id,
                              activePlaylistTracks.map((t) => t.id),
                            )
                          }
                          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] disabled:opacity-40 whitespace-nowrap min-h-[40px]"
                        >
                          <Play className="w-3.5 h-3.5" />
                          전체 재생
                        </button>

                        {currentTrack && (
                          <button
                            type="button"
                            onClick={() => setLyricsOpen(true)}
                            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap min-h-[40px] ${
                              lyricsOpen
                                ? 'bg-[var(--brand-accent-soft)] text-[var(--brand-accent)] border border-[var(--brand-accent)]'
                                : 'border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                            }`}
                          >
                            <Mic2 className="w-3.5 h-3.5" />
                            가사 표기
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={
                            appendingPlaylistId === activePlaylist.id ||
                            refreshingPlaylistId === activePlaylist.id
                          }
                          onClick={() => void handleAppendFiveSimilarTracks(activePlaylist.id)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-[var(--brand-accent)]/50 bg-[var(--brand-accent-soft)] text-[var(--brand-accent)] hover:opacity-90 disabled:opacity-60 whitespace-nowrap min-h-[40px]"
                        >
                          {appendingPlaylistId === activePlaylist.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Plus className="w-3.5 h-3.5" />
                          )}
                          {appendingPlaylistId === activePlaylist.id
                            ? appendProgressText || '비슷한 5곡 추가 중...'
                            : '곡 좀더 추가하기 (5곡)'}
                        </button>

                        <button
                          type="button"
                          disabled={
                            refreshingPlaylistId === activePlaylist.id ||
                            appendingPlaylistId === activePlaylist.id
                          }
                          onClick={() => void handleRefreshPlaylist(activePlaylist.id)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-60 whitespace-nowrap min-h-[40px]"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${
                              refreshingPlaylistId === activePlaylist.id ? 'animate-spin' : ''
                            }`}
                          />
                          {refreshingPlaylistId === activePlaylist.id
                            ? '새 추천 곡 탐색 중...'
                            : activePlaylist.creationMode === 'theme_prompt'
                              ? '새로고침 · 테마 맞춤 새 곡 추천'
                              : activePlaylist.creationMode === 'similar_expand'
                                ? '새로고침 · 새 유사 곡 추천'
                                : '새로고침 · 현재 목록 기반 재구성'}
                        </button>

                        <button
                          type="button"
                          onClick={() => setExportModalOpen(true)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 whitespace-nowrap min-h-[40px]"
                        >
                          <Send className="w-3.5 h-3.5" />
                          유튜브 · 멜론 · 스포티파이 연동
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleDeletePlaylist(activePlaylist.id)}
                          aria-label="플레이리스트 삭제"
                          className="p-2 rounded-xl text-zinc-400 hover:text-red-500 hover:bg-red-500/10 min-w-[40px] min-h-[40px] flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Swipeable Tracks Section */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        마음에 들지 않는 곡은 왼쪽으로 스와이프하면 즉시 목록에서 삭제됩니다
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={() => openPlaylistBuilder('similar_expand')}
                          className="text-xs font-medium text-[var(--brand-accent)] hover:underline whitespace-nowrap"
                        >
                          + 맞춤 곡 추천
                        </button>
                        <button
                          type="button"
                          onClick={() => openPlaylistBuilder('library_only')}
                          className="text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:underline whitespace-nowrap"
                        >
                          + 기존 곡만으로 짜기
                        </button>
                      </div>
                    </div>

                    {activePlaylistTracks.length === 0 ? (
                      <div className="py-12 text-center rounded-xl border border-dashed border-zinc-300 dark:border-zinc-800 space-y-3">
                        <p className="text-sm text-zinc-500 dark:text-zinc-400">
                          플레이리스트에 남은 곡이 없습니다.
                        </p>
                        <button
                          type="button"
                          onClick={() => void handleRefreshPlaylist(activePlaylist.id)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          보관함 곡으로 다시 채우기
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {activePlaylistTracks.map((track, idx) => (
                          <SwipeablePlaylistTrack
                            key={track.id}
                            track={track}
                            index={idx}
                            isCurrent={currentTrackId === track.id}
                            isPlaying={currentTrackId === track.id && isPlaying}
                            onPlay={() =>
                              void playTrackById(
                                track.id,
                                activePlaylistTracks.map((t) => t.id),
                              )
                            }
                            onRemove={() =>
                              void handleSwipeRemoveFromPlaylist(activePlaylist.id, track.id)
                            }
                            onDownloadMp3={() => void handleDownloadMp3File(track)}
                          />
                        ))}

                        <div className="pt-3 flex justify-center">
                          <button
                            type="button"
                            disabled={
                              appendingPlaylistId === activePlaylist.id ||
                              refreshingPlaylistId === activePlaylist.id
                            }
                            onClick={() => void handleAppendFiveSimilarTracks(activePlaylist.id)}
                            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-[#0B0D10] text-zinc-800 dark:text-zinc-100 hover:border-[var(--brand-accent)] hover:text-[var(--brand-accent)] disabled:opacity-60 transition-colors min-h-[42px]"
                          >
                            {appendingPlaylistId === activePlaylist.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Plus className="w-3.5 h-3.5" />
                            )}
                            {appendingPlaylistId === activePlaylist.id
                              ? appendProgressText || '비슷한 스타일 5곡 추가 중...'
                              : '곡 좀더 추가하기 · 비슷한 노래 5곡 자동 추가'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-8 md:p-12 text-center space-y-4">
                  <Sparkles className="w-8 h-8 text-[var(--brand-accent)] mx-auto" />
                  <h2 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">
                    나만의 맞춤 플레이리스트 스튜디오
                  </h2>
                  <p className="text-sm text-zinc-500 dark:text-zinc-400 max-w-lg mx-auto leading-relaxed">
                    유튜브, 멜론, 스포티파이, 영상 링크나 음악 검색으로 곡을 MP3로 저장한 뒤, 원하는 곡들을 골라 맞춤형 플레이리스트를 만들고 바로 플랫폼과 연동해 보세요.
                  </p>
                  <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => openPlaylistBuilder('theme_prompt')}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] min-h-[44px]"
                    >
                      <Wand2 className="w-4 h-4" />
                      아무 음악 없이 테마만으로 플리 만들기
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('add')}
                      className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[44px]"
                    >
                      <Plus className="w-4 h-4" />
                      링크·검색으로 곡 추가하기
                    </button>
                    {vaultTracks.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => openPlaylistBuilder('similar_expand')}
                          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 min-h-[44px]"
                        >
                          <Sparkles className="w-4 h-4 text-[var(--brand-accent)]" />
                          비슷한 스타일 맞춤 플리
                        </button>
                        <button
                          type="button"
                          onClick={() => openPlaylistBuilder('library_only')}
                          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 min-h-[44px]"
                        >
                          <Library className="w-4 h-4" />
                          기존 곡만으로 만들기
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: MP3 VAULT & LINK HISTORY */}
        {activeTab === 'vault' && (
          <div className="space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                  암호화된 오프라인 MP3 보관함
                </h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-0.5">
                  저장한 모든 음악은 AES-256-GCM 암호화되어 오프라인에서도 즉시 재생 및 MP3 다운로드가 가능합니다
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {filteredVaultTracks.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      void playTrackById(
                        filteredVaultTracks[0].id,
                        filteredVaultTracks.map((t) => t.id),
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 whitespace-nowrap min-h-[40px]"
                  >
                    <Play className="w-3.5 h-3.5" />
                    보관함 전체 재생
                  </button>
                )}
                {vaultTracks.some((t) => t.platform !== 'local_file' && t.bitrateKbps < 320) && (
                  <button
                    type="button"
                    disabled={upgradingQuality}
                    onClick={() => void handleUpgradeAllToMaxQuality()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-[var(--brand-accent)] text-[var(--brand-accent)] hover:bg-[var(--brand-accent-soft)] disabled:opacity-50 whitespace-nowrap min-h-[40px]"
                  >
                    <Sparkles className={`w-3.5 h-3.5 ${upgradingQuality ? 'animate-spin' : ''}`} />
                    {upgradingQuality ? '최상 음질 변환 중...' : '기존 곡 320kbps 최상 음질 변환'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab('add')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap min-h-[40px]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  곡 추가
                </button>
                <button
                  type="button"
                  disabled={vaultTracks.length === 0}
                  onClick={() => openPlaylistBuilder('library_only')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 whitespace-nowrap min-h-[40px]"
                >
                  <Library className="w-3.5 h-3.5" />
                  기존 곡만으로 플리 짜기
                </button>
                <button
                  type="button"
                  disabled={vaultTracks.length === 0}
                  onClick={() => openPlaylistBuilder('similar_expand')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] disabled:opacity-40 whitespace-nowrap min-h-[40px]"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  맞춤 추천 플리
                </button>
              </div>
            </div>

            {/* Filter Strip */}
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={vaultFilter}
                  onChange={(e) => setVaultFilter(e.target.value)}
                  placeholder="보관된 곡 제목, 아티스트, 앨범 검색"
                  className="w-full pl-10 pr-4 py-2.5 text-sm rounded-xl bg-white dark:bg-[#12151A] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 min-h-[44px]"
                />
              </div>
              <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-200/70 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
                {[
                  {id: 'all', label: '전체'},
                  {id: 'youtube', label: 'YouTube'},
                  {id: 'youtube_music', label: 'YT Music'},
                  {id: 'melon', label: 'Melon'},
                  {id: 'spotify', label: 'Spotify'},
                  {id: 'catalog_search', label: '검색 추가'},
                  {id: 'local_file', label: '로컬 변환'},
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setVaultPlatformFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      vaultPlatformFilter === tab.id
                        ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium shadow-sm'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Track List */}
            {vaultTracks.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-10 text-center space-y-3">
                <HardDriveDownload className="w-8 h-8 text-zinc-400 mx-auto" />
                <p className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  보관된 MP3 음악이 아직 없습니다
                </p>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  링크 붙여넣기 또는 음악 검색으로 첫 번째 곡을 오프라인 보관함에 저장해 보세요.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('add')}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] min-h-[44px]"
                >
                  <Plus className="w-4 h-4" />
                  링크 · 검색으로 곡 추가하기
                </button>
              </div>
            ) : filteredVaultTracks.length === 0 ? (
              <div className="py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
                검색 조건에 맞는 곡이 없습니다.
              </div>
            ) : (
              <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] divide-y divide-zinc-200 dark:divide-zinc-800/80 overflow-hidden">
                {filteredVaultTracks.map((track) => {
                  const isCurrent = currentTrackId === track.id;
                  return (
                    <div
                      key={track.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5 hover:bg-zinc-50 dark:hover:bg-[#161A21] transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => void playTrackById(track.id, [track.id])}
                        aria-label={`${track.title} 단일 곡 재생`}
                        className="flex items-center gap-3.5 min-w-0 flex-1 text-left group"
                      >
                        <div className="relative w-12 h-12 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-800 shrink-0 flex items-center justify-center">
                          <img
                            src={
                              isSafeDisplayUrl(track.artworkUrl)
                                ? track.artworkUrl
                                : pickStudioCover(track.title)
                            }
                            alt={track.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              if (e.currentTarget.dataset.fallbackApplied) return;
                              e.currentTarget.dataset.fallbackApplied = '1';
                              e.currentTarget.src = pickStudioCover(track.title);
                            }}
                            className="w-full h-full object-cover"
                          />
                          <span
                            className={`absolute inset-0 flex items-center justify-center bg-black/50 text-white transition-opacity ${
                              isCurrent ? 'opacity-100' : 'opacity-80 sm:opacity-0 sm:group-hover:opacity-100'
                            }`}
                          >
                            {isCurrent && isPlaying ? (
                              <Pause className="w-4 h-4" />
                            ) : (
                              <Play className="w-4 h-4" />
                            )}
                          </span>
                        </div>

                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-sm font-semibold truncate ${
                              isCurrent ? 'text-[var(--brand-accent)]' : 'text-zinc-900 dark:text-zinc-100'
                            }`}
                          >
                            {track.title}
                          </p>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                            {track.artist} · {getPlatformLabel(track.platform)} ·{' '}
                            {getAudioOriginLabel(track.audioOrigin)} ·{' '}
                            <span className="font-mono">{track.bitrateKbps || 320}kbps</span> ·{' '}
                            <span className="font-mono">{formatDuration(track.durationSec)}</span> ·{' '}
                            <span className="font-mono">{formatBytes(track.fileSizeBytes)}</span>
                          </p>
                        </div>
                      </button>

                      <div className="flex flex-wrap items-center gap-1.5 self-end sm:self-center shrink-0">
                        <button
                          type="button"
                          onClick={() => void playTrackById(track.id, [track.id])}
                          title="이 곡만 단일 재생"
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg min-h-[36px] whitespace-nowrap transition-colors ${
                            isCurrent && isPlaying
                              ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                              : 'border border-[var(--brand-accent)]/50 text-[var(--brand-accent)] hover:bg-[var(--brand-accent-soft)]'
                          }`}
                        >
                          {isCurrent && isPlaying ? (
                            <>
                              <Pause className="w-3.5 h-3.5" />
                              일시정지
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5" />
                              재생
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setReplacingTrackId(track.id);
                            replaceInputRef.current?.click();
                          }}
                          title="로컬 영상/오디오 파일로 MP3 교체"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[36px] whitespace-nowrap"
                        >
                          <FileAudio className="w-3.5 h-3.5" />
                          MP3 교체
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDownloadMp3File(track)}
                          title="기기에 MP3 저장"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 min-h-[36px] whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          MP3 저장
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTrackFromVault(track.id)}
                          aria-label={`${track.title} 삭제`}
                          className="p-2 rounded-lg text-zinc-400 hover:text-red-500 hover:bg-red-500/10 min-w-[36px] min-h-[36px] flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Saved Link History */}
            {history.length > 0 && (
              <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  <Link2 className="w-4 h-4 text-[var(--brand-accent)]" />
                  <span>최근 추가한 링크 및 검색 기록 ({history.length})</span>
                </div>
                <div className="divide-y divide-zinc-200 dark:divide-zinc-800/70 max-h-52 overflow-y-auto">
                  {history.slice(0, 15).map((entry) => (
                    <div
                      key={entry.id}
                      className="py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-zinc-800 dark:text-zinc-200 truncate">
                          {entry.title} — {entry.artist}
                        </p>
                        <p className="text-zinc-500 dark:text-zinc-400 truncate font-mono mt-0.5">
                          {entry.url}
                        </p>
                      </div>
                      <span className="text-zinc-500 dark:text-zinc-400 whitespace-nowrap shrink-0">
                        {getPlatformLabel(entry.platform)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: ADD MUSIC (LINK, SEARCH, FILE) */}
        {activeTab === 'add' && (
          <div className="space-y-6">
            <AddMediaStudio
              initialMode={addStudioMode}
              onModeChange={setAddStudioMode}
              onAddTrackFromExtract={handleAddTrackFromExtract}
              onAddTrackFromFile={handleAddTrackFromFile}
              existingSourceUrls={existingSourceUrls}
              onAfterAdd={() => {
                // Keep user on add studio or let them jump straight to playlist builder
              }}
            />

            {vaultTracks.length > 0 && (
              <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12151A] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    추가한 곡으로 바로 맞춤 플레이리스트 구성하기
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                    현재 보관함에 {vaultTracks.length}곡이 암호화 저장되어 있습니다. 원하는 곡을 골라 새 플레이리스트를 만들거나 기존 목록을 새로고침하세요.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setActiveTab('playlists')}
                    className="px-4 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 min-h-[40px]"
                  >
                    플레이리스트 보기
                  </button>
                  <button
                    type="button"
                    onClick={() => openPlaylistBuilder('library_only')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[40px]"
                  >
                    <Library className="w-3.5 h-3.5" />
                    기존 곡만으로 만들기
                  </button>
                  <button
                    type="button"
                    onClick={() => openPlaylistBuilder('similar_expand')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] min-h-[40px]"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    비슷한 스타일 맞춤 플리 만들기
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: SECURITY & ENCRYPTION */}
        {activeTab === 'security' && (
          <VaultSecurityView
            securityInfo={securityInfo}
            trackCount={vaultTracks.length}
            playlistCount={playlists.length}
            onEnablePasscode={async (passcode) => {
              await cryptoVault.enablePasscodeLock(passcode);
              await refreshSecurityInfo();
            }}
            onDisablePasscode={async () => {
              await cryptoVault.disablePasscodeLock();
              await refreshSecurityInfo();
            }}
            onLockNow={() => {
              cryptoVault.lock();
              setVaultLocked(true);
            }}
            onClearVault={async () => {
              if (audioRef.current) {
                audioRef.current.pause();
              }
              setCurrentTrackId(null);
              await cryptoVault.clearAllVaultData();
              await loadVaultData();
            }}
          />
        )}
      </main>

      {/* Undo Swipe-Delete Toast */}
      {undoToast && (
        <div className="fixed bottom-36 md:bottom-24 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-4 py-2.5 shadow-xl text-xs font-medium">
          <span>"{undoToast.track.title}" 곡을 목록에서 제외했습니다.</span>
          <button
            type="button"
            onClick={() => void handleUndoSwipeRemove()}
            className="inline-flex items-center gap-1 font-semibold text-[var(--brand-accent)] hover:underline"
          >
            <Undo2 className="w-3.5 h-3.5" />
            되돌리기
          </button>
          <button
            type="button"
            onClick={() => setUndoToast(null)}
            className="opacity-70 hover:opacity-100 ml-1"
          >
            닫기
          </button>
        </div>
      )}

      {/* Docked Studio Audio Player */}
      <AudioPlayerBar
        track={currentTrack}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        shuffle={shuffle}
        repeat={repeat}
        volume={volume}
        playbackRate={playbackRate}
        lyricsOpen={lyricsOpen}
        analyser={analyserRef.current}
        onTogglePlay={() => {
          if (currentTrack) void playTrackById(currentTrack.id);
        }}
        onPrev={handlePrevTrack}
        onNext={handleNextTrack}
        onSeek={(time) => seekAudioToTime(time, false)}
        onToggleShuffle={() => setShuffle((s) => !s)}
        onToggleRepeat={() => setRepeat((r) => !r)}
        onVolumeChange={setVolume}
        onPlaybackRateChange={(val) => setPlaybackRate(clampPlaybackSpeed(val))}
        onToggleLyrics={() => setLyricsOpen((open) => !open)}
        onDownloadCurrent={() => {
          if (currentTrack) void handleDownloadMp3File(currentTrack);
        }}
      />

      {/* Synchronized YouTube Music / Spotify Style Lyrics Stage */}
      <LyricsOverlay
        isOpen={lyricsOpen}
        onClose={() => setLyricsOpen(false)}
        track={currentTrack}
        themeMode={theme}
        customBgColor={customBgColor}
        playlistName={
          activePlaylist && currentTrack && activePlaylist.trackIds.includes(currentTrack.id)
            ? activePlaylist.name
            : null
        }
        queueTracks={queueTracks}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        shuffle={shuffle}
        repeat={repeat}
        volume={volume}
        playbackRate={playbackRate}
        lyrics={currentTrack?.lyrics || null}
        candidates={currentTrack ? lyricsCandidatesMap[currentTrack.id] || [] : []}
        loading={lyricsLoading}
        error={lyricsError}
        lyricLoop={lyricLoop}
        onTogglePlay={() => {
          if (currentTrack) void playTrackById(currentTrack.id);
        }}
        onPrev={handlePrevTrack}
        onNext={handleNextTrack}
        onSeek={(time) => seekAudioToTime(time, false)}
        onSeekAndPlay={(time) => seekAudioToTime(time, true)}
        onToggleShuffle={() => setShuffle((s) => !s)}
        onToggleRepeat={() => setRepeat((r) => !r)}
        onVolumeChange={setVolume}
        onPlaybackRateChange={(val) => setPlaybackRate(clampPlaybackSpeed(val))}
        onPlayQueueTrack={(trackId) => void playTrackById(trackId, queueTrackIds)}
        onSearchLyrics={(customQuery) => {
          if (currentTrack) {
            void fetchLyricsForTrack(currentTrack, customQuery);
          }
        }}
        onSelectCandidate={(cand) => {
          if (currentTrack) {
            void handleSelectLyricCandidate(currentTrack.id, cand);
          }
        }}
        onSetLyricLoop={(loop) => setLyricLoop(loop)}
        onClearLyricLoop={() => setLyricLoop(null)}
        onUpdateLyricSync={(trackId, offset, scale) =>
          void handleUpdateLyricSync(trackId, offset, scale)
        }
      />

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="모바일 하단 탭"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 border-t border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-[#0B0D10]/95 backdrop-blur-md grid grid-cols-5 items-center"
      >
        {[
          {id: 'home' as const, label: '홈', icon: Home},
          {id: 'playlists' as const, label: '플레이리스트', icon: ListMusic},
          {id: 'vault' as const, label: '보관함', icon: HardDriveDownload},
          {id: 'add' as const, label: '링크 추가', icon: Link2},
          {id: 'security' as const, label: '보안', icon: Shield},
        ].map((item) => {
          const Icon = item.icon;
          const active =
            item.id === 'add'
              ? activeTab === 'add' && addStudioMode !== 'search'
              : activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id === 'add') {
                  openAddStudio('link');
                } else {
                  setActiveTab(item.id);
                }
              }}
              className={`flex flex-col items-center justify-center h-full transition-colors ${
                active ? 'text-[var(--brand-accent)]' : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[10px] font-medium mt-1">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Modals */}
      <PlaylistBuilderModal
        isOpen={builderOpen}
        onClose={() => setBuilderOpen(false)}
        tracks={vaultTracks}
        history={history}
        initialCreationMode={builderInitialMode}
        creatingStatus={playlistCreatingStatus}
        onCreatePlaylist={async (payload) => {
          await handleCreatePlaylist(payload);
        }}
      />

      <PlatformExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        playlist={activePlaylist}
        tracks={activePlaylistTracks}
        onRecordSync={(playlistId, platform, externalUrl) =>
          void handleRecordPlatformSync(playlistId, platform, externalUrl)
        }
        onDownloadOfflinePlaylistBundle={(pl, plTracks) =>
          void handleDownloadOfflinePlaylistBundle(pl, plTracks)
        }
      />
    </div>
  );
}
