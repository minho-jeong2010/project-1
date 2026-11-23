import {Gauge, RotateCcw} from 'lucide-react';
import React, {useEffect, useRef, useState} from 'react';

export const MIN_PLAYBACK_SPEED = 0.25;
export const MAX_PLAYBACK_SPEED = 4.0;
const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

export function clampPlaybackSpeed(val: number): number {
  if (!Number.isFinite(val)) return 1;
  const clamped = Math.min(MAX_PLAYBACK_SPEED, Math.max(MIN_PLAYBACK_SPEED, val));
  return Math.round(clamped * 100) / 100;
}

export function formatPlaybackSpeed(val: number): string {
  const fixed = clampPlaybackSpeed(val);
  if (Number.isInteger(fixed)) return `${fixed}x`;
  return `${Number(fixed.toFixed(2))}x`;
}

interface PlaybackSpeedControlProps {
  value: number;
  onChange: (nextSpeed: number) => void;
  variant?: 'bar' | 'overlay';
  isLightSurface?: boolean;
  compact?: boolean;
  alignPopover?: 'top-right' | 'bottom-right';
}

export const PlaybackSpeedControl: React.FC<PlaybackSpeedControlProps> = ({
  value,
  onChange,
  variant = 'bar',
  isLightSurface = false,
  compact = false,
  alignPopover = 'top-right',
}) => {
  const [open, setOpen] = useState(false);
  const [draftInput, setDraftInput] = useState(String(clampPlaybackSpeed(value)));
  const containerRef = useRef<HTMLDivElement | null>(null);

  const normalizedValue = clampPlaybackSpeed(value);
  const isCustomSpeed = Math.abs(normalizedValue - 1) > 0.001;

  useEffect(() => {
    setDraftInput(String(normalizedValue));
  }, [normalizedValue]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, [open]);

  const commitDraft = () => {
    const parsed = parseFloat(draftInput);
    if (Number.isFinite(parsed)) {
      const clamped = clampPlaybackSpeed(parsed);
      onChange(clamped);
      setDraftInput(String(clamped));
    } else {
      setDraftInput(String(normalizedValue));
    }
  };

  const triggerClass =
    variant === 'overlay'
      ? isCustomSpeed
        ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)]'
        : isLightSurface
          ? 'bg-black/8 text-[#0B0D10] hover:bg-black/14'
          : 'bg-white/12 text-white hover:bg-white/20'
      : isCustomSpeed
        ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)]'
        : 'border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800';

  const popoverSurfaceClass =
    variant === 'overlay'
      ? isLightSurface
        ? 'bg-white text-[#0B0D10] border-black/12 shadow-2xl'
        : 'bg-[#141820] text-white border-white/15 shadow-2xl'
      : 'bg-white dark:bg-[#141820] text-zinc-900 dark:text-zinc-100 border-zinc-200 dark:border-zinc-800 shadow-2xl';

  const popoverPositionClass =
    alignPopover === 'bottom-right'
      ? 'top-full mt-2 right-0'
      : 'bottom-full mb-2 right-0';

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="재생 속도 배속 조절"
        aria-expanded={open}
        title="재생 속도 (0.25x ~ 4x)"
        className={`inline-flex items-center justify-center gap-1 font-mono font-semibold tabular-nums rounded-lg transition-colors whitespace-nowrap shrink-0 ${
          compact ? 'px-2 py-2 text-xs min-h-[40px]' : 'px-2.5 py-2 text-xs min-h-[38px]'
        } ${triggerClass}`}
      >
        <Gauge className="w-3.5 h-3.5 shrink-0" />
        <span>{formatPlaybackSpeed(normalizedValue)}</span>
      </button>

      {open && (
        <div
          role="region"
          aria-label="배속 선택 (0.25x ~ 4x)"
          className={`absolute ${popoverPositionClass} z-50 w-72 rounded-2xl border p-4 space-y-3.5 ${popoverSurfaceClass}`}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold">재생 속도 (배속)</p>
              <p className="text-[11px] opacity-60">최소 0.25x · 최대 4x</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-bold tabular-nums text-[var(--brand-accent)]">
                {formatPlaybackSpeed(normalizedValue)}
              </span>
              {isCustomSpeed && (
                <button
                  type="button"
                  onClick={() => onChange(1)}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-lg border border-current/20 hover:bg-current/10 whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" />
                  1x
                </button>
              )}
            </div>
          </div>

          {/* Continuous Range Slider */}
          <div className="space-y-1">
            <input
              type="range"
              min={MIN_PLAYBACK_SPEED}
              max={MAX_PLAYBACK_SPEED}
              step={0.05}
              value={normalizedValue}
              onChange={(e) => onChange(clampPlaybackSpeed(Number(e.target.value)))}
              aria-label="배속 슬라이더"
              className="studio-range w-full h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-700"
            />
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums opacity-55">
              <span>0.25x</span>
              <span>1x</span>
              <span>2x</span>
              <span>3x</span>
              <span>4x</span>
            </div>
          </div>

          {/* Fine Adjustment + Direct Input */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onChange(clampPlaybackSpeed(normalizedValue - 0.05))}
              disabled={normalizedValue <= MIN_PLAYBACK_SPEED}
              className="px-2.5 py-1.5 text-xs font-mono font-semibold rounded-lg border border-current/15 hover:bg-current/10 disabled:opacity-40 min-h-[34px]"
            >
              -0.05
            </button>
            <div className="flex-1 flex items-center rounded-lg border border-current/20 px-2 py-1 min-h-[34px]">
              <input
                type="number"
                min={MIN_PLAYBACK_SPEED}
                max={MAX_PLAYBACK_SPEED}
                step={0.05}
                value={draftInput}
                onChange={(e) => {
                  setDraftInput(e.target.value);
                  const num = parseFloat(e.target.value);
                  if (Number.isFinite(num) && num >= MIN_PLAYBACK_SPEED && num <= MAX_PLAYBACK_SPEED) {
                    onChange(clampPlaybackSpeed(num));
                  }
                }}
                onBlur={commitDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitDraft();
                  }
                }}
                aria-label="배속 직접 입력"
                className="w-full bg-transparent text-center font-mono text-xs font-semibold tabular-nums focus:outline-none"
              />
              <span className="text-xs font-mono opacity-60 ml-0.5">x</span>
            </div>
            <button
              type="button"
              onClick={() => onChange(clampPlaybackSpeed(normalizedValue + 0.05))}
              disabled={normalizedValue >= MAX_PLAYBACK_SPEED}
              className="px-2.5 py-1.5 text-xs font-mono font-semibold rounded-lg border border-current/15 hover:bg-current/10 disabled:opacity-40 min-h-[34px]"
            >
              +0.05
            </button>
          </div>

          {/* Quick Presets */}
          <div className="grid grid-cols-3 gap-1.5">
            {SPEED_PRESETS.map((preset) => {
              const active = Math.abs(normalizedValue - preset) < 0.001;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onChange(preset)}
                  className={`py-1.5 text-xs font-mono font-semibold tabular-nums rounded-lg transition-colors min-h-[34px] ${
                    active
                      ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                      : 'border border-current/15 hover:bg-current/10'
                  }`}
                >
                  {formatPlaybackSpeed(preset)}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
