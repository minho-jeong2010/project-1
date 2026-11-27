import {Download, GripVertical, Pause, Play, Trash2} from 'lucide-react';
import {motion, useMotionValue, useTransform} from 'motion/react';
import React from 'react';
import type {TrackMetadata} from '../types';
import {
  formatDuration,
  getPlatformLabel,
  isSafeDisplayUrl,
  pickStudioCover,
} from '../utils/format';

interface SwipeablePlaylistTrackProps {
  track: TrackMetadata;
  index: number;
  isCurrent: boolean;
  isPlaying: boolean;
  onPlay: () => void;
  onRemove: () => void;
  onDownloadMp3: () => void;
}

export const SwipeablePlaylistTrack: React.FC<SwipeablePlaylistTrackProps> = ({
  track,
  index,
  isCurrent,
  isPlaying,
  onPlay,
  onRemove,
  onDownloadMp3,
}) => {
  const x = useMotionValue(0);
  const deleteBgOpacity = useTransform(x, [-120, -25, 0], [1, 0.4, 0]);

  return (
    <div className="relative overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800/80 bg-zinc-100 dark:bg-zinc-900">
      {/* Swipe reveal delete backdrop */}
      <motion.div
        style={{opacity: deleteBgOpacity}}
        className="absolute inset-0 flex items-center justify-end px-6 bg-red-600 text-white pointer-events-none"
      >
        <div className="flex items-center gap-2 text-xs font-semibold">
          <Trash2 className="w-4 h-4" />
          <span>스와이프하여 목록에서 삭제</span>
        </div>
      </motion.div>

      {/* Draggable / Swipeable foreground track row */}
      <motion.div
        style={{x}}
        drag="x"
        dragDirectionLock
        dragConstraints={{left: -150, right: 0}}
        dragElastic={0.14}
        dragSnapToOrigin
        onDragEnd={(_event, info) => {
          if (info.offset.x <= -82 || info.velocity.x <= -450) {
            onRemove();
          }
        }}
        className={`relative z-10 flex items-center justify-between gap-3 px-3.5 py-3 select-none cursor-grab active:cursor-grabbing transition-colors ${
          isCurrent
            ? 'bg-zinc-50 dark:bg-[#191D24]'
            : 'bg-white dark:bg-[#12151A] hover:bg-zinc-50/90 dark:hover:bg-[#161A20]'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span
            className="text-zinc-400 dark:text-zinc-600 hidden sm:inline-flex items-center"
            title="왼쪽으로 스와이프하여 삭제"
          >
            <GripVertical className="w-4 h-4" />
          </span>

          <span className="w-6 text-right font-mono text-xs text-zinc-400 tabular-nums shrink-0">
            {String(index + 1).padStart(2, '0')}
          </span>

          <button
            type="button"
            onClick={onPlay}
            aria-label={`${track.title} 재생`}
            className="relative w-11 h-11 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-800 shrink-0 group flex items-center justify-center"
          >
            <img
              src={isSafeDisplayUrl(track.artworkUrl) ? track.artworkUrl : pickStudioCover(track.title)}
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
                isCurrent ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              {isCurrent && isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </span>
          </button>

          <div className="min-w-0">
            <p
              className={`text-sm font-medium truncate ${
                isCurrent ? 'text-[var(--brand-accent)]' : 'text-zinc-900 dark:text-zinc-100'
              }`}
            >
              {track.title}
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
              {track.artist} · {getPlatformLabel(track.platform)} ·{' '}
              <span className="font-mono">{formatDuration(track.durationSec)}</span> ·{' '}
              <span className="font-mono">{track.bitrateKbps || 320}kbps</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onDownloadMp3}
            title="MP3 파일로 기기에 저장"
            aria-label={`${track.title} MP3 다운로드`}
            className="p-2 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors min-w-[40px] min-h-[40px] flex items-center justify-center"
          >
            <Download className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            title="플레이리스트에서 삭제"
            aria-label={`${track.title} 플레이리스트에서 삭제`}
            className="p-2 rounded-lg text-zinc-500 hover:text-red-500 dark:text-zinc-400 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors min-w-[40px] min-h-[40px] flex items-center justify-center"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </motion.div>
    </div>
  );
};
