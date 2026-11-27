import {
  Download,
  Mic2,
  Pause,
  Play,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import React, {useEffect, useRef} from 'react';
import type {TrackMetadata} from '../types';
import {
  formatDuration,
  getPlatformLabel,
  isSafeDisplayUrl,
  pickStudioCover,
} from '../utils/format';
import {PlaybackSpeedControl} from './PlaybackSpeedControl';

interface AudioPlayerBarProps {
  track: TrackMetadata | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  repeat: boolean;
  volume: number;
  playbackRate: number;
  lyricsOpen: boolean;
  analyser: AnalyserNode | null;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onToggleShuffle: () => void;
  onToggleRepeat: () => void;
  onVolumeChange: (val: number) => void;
  onPlaybackRateChange: (val: number) => void;
  onToggleLyrics: () => void;
  onDownloadCurrent: () => void;
}

export const AudioPlayerBar: React.FC<AudioPlayerBarProps> = ({
  track,
  isPlaying,
  currentTime,
  duration,
  shuffle,
  repeat,
  volume,
  playbackRate,
  lyricsOpen,
  analyser,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onToggleShuffle,
  onToggleRepeat,
  onVolumeChange,
  onPlaybackRateChange,
  onToggleLyrics,
  onDownloadCurrent,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const bars = 24;
    const freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    const readAccent = () =>
      getComputedStyle(document.documentElement).getPropertyValue('--brand-accent').trim() ||
      '#E84A27';
    let accentHex = readAccent();

    const styleObserver = new MutationObserver(() => {
      accentHex = readAccent();
    });
    styleObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class'],
    });

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const barWidth = canvas.width / bars;

      if (analyser && freqData && isPlaying) {
        analyser.getByteFrequencyData(freqData);
      }

      for (let i = 0; i < bars; i++) {
        let ratio = 0.14;
        if (freqData && isPlaying) {
          const idx = Math.min(freqData.length - 1, Math.floor((i / bars) * (freqData.length * 0.6)));
          ratio = Math.max(0.14, freqData[idx] / 255);
        } else if (isPlaying) {
          ratio = 0.25 + 0.45 * Math.abs(Math.sin(Date.now() * 0.004 + i * 0.4));
        }

        const h = Math.max(3, ratio * canvas.height);
        const y = canvas.height - h;
        ctx.fillStyle = isPlaying ? accentHex : 'rgba(113,113,122,0.45)';
        ctx.fillRect(i * barWidth + 1, y, Math.max(2, barWidth - 2), h);
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      styleObserver.disconnect();
    };
  }, [analyser, isPlaying]);

  if (!track) return null;

  const safeDuration = Math.max(duration || track.durationSec || 1, 1);

  return (
    <div className="fixed bottom-16 md:bottom-0 left-0 right-0 z-40 border-t border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-[#0E1116]/95 backdrop-blur-md">
      {/* Top thin progress track for mobile/quick view */}
      <div className="px-4 md:px-6 py-2.5 max-w-7xl mx-auto flex items-center justify-between gap-2 sm:gap-4">
        {/* Track Info */}
        <div className="flex items-center gap-3 min-w-0 flex-1 md:flex-initial md:w-52 lg:w-64">
          <img
            src={isSafeDisplayUrl(track.artworkUrl) ? track.artworkUrl : pickStudioCover(track.title)}
            alt={track.title}
            referrerPolicy="no-referrer"
            onError={(e) => {
              if (e.currentTarget.dataset.fallbackApplied) return;
              e.currentTarget.dataset.fallbackApplied = '1';
              e.currentTarget.src = pickStudioCover(track.title);
            }}
            className="w-11 h-11 rounded-lg object-cover bg-zinc-200 dark:bg-zinc-800 shrink-0"
          />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              {track.title}
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
              {track.artist} · {getPlatformLabel(track.platform)}
            </p>
          </div>
        </div>

        {/* Center Controls + Scrubbing */}
        <div className="flex flex-col items-center gap-1 flex-1 max-w-xl min-w-0">
          <div className="flex items-center gap-1 sm:gap-3">
            <button
              type="button"
              onClick={onToggleShuffle}
              aria-label="셔플 재생"
              className={`hidden sm:inline-flex p-2 rounded-lg transition-colors min-w-[36px] min-h-[36px] items-center justify-center ${
                shuffle ? 'text-[var(--brand-accent)]' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'
              }`}
            >
              <Shuffle className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onPrev}
              aria-label="이전 곡"
              className="p-1.5 sm:p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white min-w-[34px] sm:min-w-[40px] min-h-[36px] sm:min-h-[40px] flex items-center justify-center"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? '일시정지' : '재생'}
              className="w-10 h-10 rounded-full bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] flex items-center justify-center transition-transform active:scale-95 shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={onNext}
              aria-label="다음 곡"
              className="p-1.5 sm:p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white min-w-[34px] sm:min-w-[40px] min-h-[36px] sm:min-h-[40px] flex items-center justify-center"
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onToggleRepeat}
              aria-label="반복 재생"
              className={`hidden sm:inline-flex p-2 rounded-lg transition-colors min-w-[36px] min-h-[36px] items-center justify-center ${
                repeat ? 'text-[var(--brand-accent)]' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100'
              }`}
            >
              <Repeat className="w-4 h-4" />
            </button>
          </div>

          <div className="hidden md:flex items-center gap-2.5 w-full">
            <span className="font-mono text-[11px] text-zinc-500 tabular-nums w-10 text-right">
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
              className="studio-range flex-1 h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 accent-[var(--brand-accent)]"
            />
            <span className="font-mono text-[11px] text-zinc-500 tabular-nums w-10">
              {formatDuration(safeDuration)}
            </span>
          </div>
        </div>

        {/* Mobile Quick Speed & Lyrics Buttons */}
        <div className="flex md:hidden items-center gap-1.5 shrink-0">
          <PlaybackSpeedControl
            value={playbackRate}
            onChange={onPlaybackRateChange}
            variant="bar"
            compact
          />
          <button
            type="button"
            onClick={onToggleLyrics}
            aria-label="가사 표기 열기"
            aria-pressed={lyricsOpen}
            className={`inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
              lyricsOpen
                ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                : 'border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            <Mic2 className="w-3.5 h-3.5" />
            가사
          </button>
        </div>

        {/* Right Spectrum, Volume, Speed, Lyrics & Offline Save */}
        <div className="hidden md:flex items-center gap-2 lg:gap-2.5 md:w-auto lg:w-88 justify-end shrink-0">
          <canvas ref={canvasRef} width={52} height={22} className="hidden xl:block opacity-90" />

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onVolumeChange(volume > 0 ? 0 : 0.85)}
              aria-label="음소거 전환"
              className="p-1.5 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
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
              className="studio-range hidden lg:block w-14 h-1 rounded-full bg-zinc-200 dark:bg-zinc-800"
            />
          </div>

          <PlaybackSpeedControl
            value={playbackRate}
            onChange={onPlaybackRateChange}
            variant="bar"
          />

          <button
            type="button"
            onClick={onToggleLyrics}
            aria-label="가사 표기 열기"
            aria-pressed={lyricsOpen}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              lyricsOpen
                ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)]'
                : 'border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            <Mic2 className="w-3.5 h-3.5" />
            가사 표기
          </button>

          <button
            type="button"
            onClick={onDownloadCurrent}
            title="기기에 MP3 파일 저장"
            aria-label="현재 곡 MP3 저장"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 min-h-[38px]"
          >
            <Download className="w-3.5 h-3.5" />
            MP3
          </button>
        </div>
      </div>
    </div>
  );
};
