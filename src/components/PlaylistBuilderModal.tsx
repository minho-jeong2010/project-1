import {Camera, Check, Library, Loader2, Search, Sparkles, Wand2, X} from 'lucide-react';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {STRATEGY_LABELS} from '../services/playlistCurator';
import type {
  CurationStrategy,
  LinkHistoryEntry,
  PlaylistCreationMode,
  TrackMetadata,
} from '../types';
import {
  STUDIO_COVERS,
  formatDuration,
  getPlatformLabel,
  isSafeDisplayUrl,
  pickStudioCover,
} from '../utils/format';

const QUICK_THEME_SUGGESTIONS = [
  '비 오는 날 감성 발라드',
  '새벽 드라이브 시티팝',
  '운동할 때 텐션 오르는 곡',
  '카페에서 듣기 좋은 잔잔한 인디',
  '신나는 K-POP 댄스 믹스',
  '잠들기 전 포근한 어쿠스틱',
  '추억의 명곡 발라드',
  '청량한 여름 드라이브 팝',
];

interface PlaylistBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  tracks: TrackMetadata[];
  history: LinkHistoryEntry[];
  initialCreationMode?: PlaylistCreationMode;
  creatingStatus?: string | null;
  onCreatePlaylist: (payload: {
    name: string;
    description: string;
    creationMode: PlaylistCreationMode;
    themePrompt?: string;
    includeSeedTracks: boolean;
    recommendCount: number;
    strategy: CurationStrategy;
    coverUrl: string;
    selectedTrackIds: string[];
  }) => Promise<void>;
}

export const PlaylistBuilderModal: React.FC<PlaylistBuilderModalProps> = ({
  isOpen,
  onClose,
  tracks,
  history,
  initialCreationMode = 'similar_expand',
  creatingStatus = null,
  onCreatePlaylist,
}) => {
  const [creationMode, setCreationMode] = useState<PlaylistCreationMode>(initialCreationMode);
  const [themePrompt, setThemePrompt] = useState('');
  const [includeSeedTracks, setIncludeSeedTracks] = useState(true);
  const [recommendCount, setRecommendCount] = useState<number>(10);
  const [recommendCountInput, setRecommendCountInput] = useState<string>('10');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [strategy, setStrategy] = useState<CurationStrategy>('balanced');
  const [coverUrl, setCoverUrl] = useState<string>(STUDIO_COVERS[0]);
  const [customCoverUrl, setCustomCoverUrl] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [filterText, setFilterText] = useState('');
  const [platformFilter, setPlatformFilter] = useState<string>('all');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const applyRecommendCount = (val: number) => {
    const clamped = Math.min(30, Math.max(1, Math.round(val) || 10));
    setRecommendCount(clamped);
    setRecommendCountInput(String(clamped));
  };

  const wasOpenRef = useRef(false);

  // Sync mode and smart default selection only when modal transitions from closed to open
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setCreationMode(initialCreationMode);
    setThemePrompt('');
    setRecommendCount(10);
    setRecommendCountInput('10');
    setSubmitError(null);
    setIsSubmitting(false);
    setCustomCoverUrl(null);
    setCoverUrl(STUDIO_COVERS[0]);
    if (initialCreationMode === 'similar_expand') {
      setSelectedIds(new Set(tracks.slice(0, Math.min(2, tracks.length)).map((t) => t.id)));
    } else if (initialCreationMode === 'library_only') {
      setSelectedIds(new Set(tracks.map((t) => t.id)));
    } else {
      setSelectedIds(new Set());
    }
  }, [isOpen, initialCreationMode, tracks]);

  // Keep track of which tracks came from pasted links vs search
  const historyTrackIds = useMemo(() => new Set(history.map((h) => h.trackId)), [history]);

  const filteredTracks = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return tracks.filter((t) => {
      if (platformFilter === 'links' && !historyTrackIds.has(t.id)) return false;
      if (platformFilter !== 'all' && platformFilter !== 'links' && t.platform !== platformFilter) {
        return false;
      }
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
      );
    });
  }, [tracks, filterText, platformFilter, historyTrackIds]);

  if (!isOpen) return null;

  const handleModeSwitch = (nextMode: PlaylistCreationMode) => {
    if (isSubmitting || nextMode === creationMode) return;
    setCreationMode(nextMode);
    setSubmitError(null);
    if (nextMode === 'library_only' && selectedIds.size <= 2 && tracks.length > 2) {
      setSelectedIds(new Set(tracks.map((t) => t.id)));
    } else if (nextMode === 'similar_expand' && selectedIds.size === tracks.length && tracks.length > 3) {
      setSelectedIds(new Set(tracks.slice(0, 2).map((t) => t.id)));
    }
  };

  const toggleTrack = (id: string) => {
    if (isSubmitting) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    if (isSubmitting) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const t of filteredTracks) next.add(t.id);
      return next;
    });
  };

  const clearSelection = () => {
    if (isSubmitting) return;
    setSelectedIds(new Set());
  };

  const handleCustomCoverFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const size = 512;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const minSide = Math.min(img.width, img.height);
          const sx = Math.max(0, (img.width - minSide) / 2);
          const sy = Math.max(0, (img.height - minSide) / 2);
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
          setCustomCoverUrl(dataUrl);
          setCoverUrl(dataUrl);
        }
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setSubmitError('선택한 이미지를 표지로 불러오지 못했습니다.');
    };
    img.src = objectUrl;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const trimmedTheme = themePrompt.trim();
    const chosen = tracks.filter((t) => selectedIds.has(t.id));

    if (creationMode === 'theme_prompt') {
      if (!trimmedTheme) {
        setSubmitError('원하는 플레이리스트 테마나 분위기를 입력해 주세요.');
        return;
      }
    } else if (chosen.length === 0) {
      return;
    }

    const parsedInput = Number(recommendCountInput);
    const finalRecommendCount = Math.min(
      30,
      Math.max(1, Number.isFinite(parsedInput) && parsedInput >= 1 ? Math.round(parsedInput) : recommendCount),
    );
    applyRecommendCount(finalRecommendCount);

    const finalName =
      name.trim() ||
      (creationMode === 'theme_prompt'
        ? trimmedTheme.slice(0, 32)
        : creationMode === 'similar_expand'
          ? `${chosen[0].title} 스타일 추천 믹스`
          : `내 보관함 믹스 ${new Date().toLocaleDateString('ko-KR')}`);
    const finalDesc =
      description.trim() ||
      (creationMode === 'theme_prompt'
        ? `"${trimmedTheme}" 테마 맞춤 ${finalRecommendCount}곡`
        : creationMode === 'similar_expand'
          ? `${chosen.map((t) => t.title).slice(0, 2).join(', ')} 기반 유사 스타일 ${finalRecommendCount}곡 추천`
          : `보관함 ${chosen.length}곡 구성 · ${STRATEGY_LABELS[strategy]}`);

    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onCreatePlaylist({
        name: finalName,
        description: finalDesc,
        creationMode,
        themePrompt: creationMode === 'theme_prompt' ? trimmedTheme : undefined,
        includeSeedTracks,
        recommendCount: finalRecommendCount,
        strategy,
        coverUrl,
        selectedTrackIds: chosen.map((t) => t.id),
      });
      setName('');
      setDescription('');
      setThemePrompt('');
      onClose();
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : '플레이리스트 생성 중 오류가 발생했습니다.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="playlist-builder-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl bg-white dark:bg-[#12151A] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-zinc-200 dark:border-zinc-800">
          <div>
            <h2 id="playlist-builder-title" className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              맞춤 플레이리스트 만들기
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              원하는 곡들을 일단 전부 넣으세요!
            </p>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="창 닫기"
            className="p-2 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 min-w-[40px] min-h-[40px] flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Triple Mode Switcher */}
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleModeSwitch('theme_prompt')}
                className={`flex items-start gap-3 p-3.5 rounded-xl border text-left transition-colors ${
                  creationMode === 'theme_prompt'
                    ? 'border-[var(--brand-accent)] bg-[var(--brand-accent-soft)]'
                    : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-[#0B0D10] hover:border-zinc-300 dark:hover:border-zinc-700'
                }`}
              >
                <Wand2
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    creationMode === 'theme_prompt'
                      ? 'text-[var(--brand-accent)]'
                      : 'text-zinc-400'
                  }`}
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    아무 곡 없이 테마로 만들기
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                    저장된 음악이 없어도 원하는 분위기·상황·테마만 말하면 딱 맞는 곡을 찾아 플리를 바로 만들어요
                  </p>
                </div>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleModeSwitch('similar_expand')}
                className={`flex items-start gap-3 p-3.5 rounded-xl border text-left transition-colors ${
                  creationMode === 'similar_expand'
                    ? 'border-[var(--brand-accent)] bg-[var(--brand-accent-soft)]'
                    : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-[#0B0D10] hover:border-zinc-300 dark:hover:border-zinc-700'
                }`}
              >
                <Sparkles
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    creationMode === 'similar_expand'
                      ? 'text-[var(--brand-accent)]'
                      : 'text-zinc-400'
                  }`}
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    제게 맡겨주세요!!
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                    고른 음악들을 기반으로 원하는 개수만큼 비슷한 분위기의 노래를 새로 찾아 플리를 만들어요
                  </p>
                </div>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleModeSwitch('library_only')}
                className={`flex items-start gap-3 p-3.5 rounded-xl border text-left transition-colors ${
                  creationMode === 'library_only'
                    ? 'border-[var(--brand-accent)] bg-[var(--brand-accent-soft)]'
                    : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-[#0B0D10] hover:border-zinc-300 dark:hover:border-zinc-700'
                }`}
              >
                <Library
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    creationMode === 'library_only'
                      ? 'text-[var(--brand-accent)]'
                      : 'text-zinc-400'
                  }`}
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    사용자님이 직접 커스텀
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                    외부 추천 곡을 추가하지 않고 이미 보관함에 있는 선택한 곡들로만 구성합니다
                  </p>
                </div>
              </button>
            </div>

            {creationMode === 'theme_prompt' && (
              <div className="rounded-xl border border-[var(--brand-accent)]/40 bg-[var(--brand-accent-soft)]/50 p-4 space-y-3">
                <div>
                  <label
                    htmlFor="theme-prompt-input"
                    className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100"
                  >
                    <Wand2 className="w-3.5 h-3.5 text-[var(--brand-accent)]" />
                    원하는 플레이리스트 테마 말하기 (저장된 곡 불필요)
                  </label>
                  <p className="text-[11px] text-zinc-600 dark:text-zinc-400 mt-0.5">
                    원하는 분위기, 상황, 날씨, 장르를 자유롭게 입력하면 그 테마에 맞춰 전체 음원 MP3 플레이리스트를 자동으로 완성합니다.
                  </p>
                </div>

                <input
                  id="theme-prompt-input"
                  type="text"
                  value={themePrompt}
                  disabled={isSubmitting}
                  onChange={(e) => setThemePrompt(e.target.value)}
                  placeholder="예: 비 오는 날 새벽 감성 발라드 / 드라이브할 때 듣기 좋은 시티팝 / 운동 텐션업"
                  autoFocus
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-white dark:bg-[#0B0D10] border border-zinc-300 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-[var(--brand-accent)] min-h-[44px]"
                />

                <div className="flex flex-wrap gap-1.5">
                  {QUICK_THEME_SUGGESTIONS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => setThemePrompt(preset)}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded-lg border transition-colors ${
                        themePrompt.trim() === preset
                          ? 'bg-[var(--brand-accent)] border-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                          : 'bg-white dark:bg-[#12151A] border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-[var(--brand-accent)]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(creationMode === 'similar_expand' || creationMode === 'theme_prompt') && (
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#0B0D10] p-3.5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div>
                    <label
                      htmlFor="custom-recommend-count"
                      className="text-xs font-semibold text-zinc-800 dark:text-zinc-100"
                    >
                      {creationMode === 'theme_prompt' ? '테마 맞춤 생성 곡 수' : '추가할 맞춤 노래 수'}
                    </label>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      원하는 추천 곡 수를 선택하거나 직접 입력하세요 (1~30곡)
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[5, 10, 15, 20, 30].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => applyRecommendCount(preset)}
                        className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                          recommendCount === preset
                            ? 'bg-[var(--brand-accent)] border-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                            : 'border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#12151A] text-zinc-700 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-500'
                        }`}
                      >
                        {preset}곡
                      </button>
                    ))}
                    <div className="inline-flex items-center gap-1 pl-1">
                      <input
                        id="custom-recommend-count"
                        type="number"
                        min={1}
                        max={30}
                        inputMode="numeric"
                        value={recommendCountInput}
                        disabled={isSubmitting}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setRecommendCountInput(raw);
                          const num = Number(raw);
                          if (Number.isFinite(num) && num >= 1 && num <= 30) {
                            setRecommendCount(Math.round(num));
                          }
                        }}
                        onBlur={() => applyRecommendCount(Number(recommendCountInput))}
                        className="w-16 px-2.5 py-1.5 text-xs font-mono text-center rounded-lg bg-white dark:bg-[#12151A] border border-zinc-300 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-[var(--brand-accent)]"
                      />
                      <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                        곡
                      </span>
                    </div>
                  </div>
                </div>

                {creationMode === 'similar_expand' && (
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer select-none pt-1 border-t border-zinc-200/80 dark:border-zinc-800/80 w-full">
                    <input
                      type="checkbox"
                      checked={includeSeedTracks}
                      disabled={isSubmitting}
                      onChange={(e) => setIncludeSeedTracks(e.target.checked)}
                      className="rounded border-zinc-300 dark:border-zinc-700 accent-[var(--brand-accent)]"
                    />
                    <span>선택한 기준 곡도 완성된 플레이리스트에 함께 포함</span>
                  </label>
                )}
              </div>
            )}
          </div>

          {/* Playlist Name & Strategy */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                플레이리스트 이름 (비워두면 자동 생성)
              </label>
              <input
                type="text"
                value={name}
                disabled={isSubmitting}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  creationMode === 'theme_prompt'
                    ? themePrompt.trim() || `예: 비 오는 날 감성 믹스 ${recommendCount}곡`
                    : creationMode === 'similar_expand'
                      ? `예: 밤편지 스타일 심야 추천 ${recommendCount}곡`
                      : '예: 내 보관함 베스트 믹스'
                }
                className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-[var(--brand-accent)] min-h-[44px]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                트랙 정렬 방식
              </label>
              <select
                value={strategy}
                disabled={isSubmitting}
                onChange={(e) => setStrategy(e.target.value as CurationStrategy)}
                className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-[var(--brand-accent)] min-h-[44px]"
              >
                {(Object.keys(STRATEGY_LABELS) as CurationStrategy[]).map((key) => (
                  <option key={key} value={key}>
                    {STRATEGY_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Cover Picker */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex-1">
              <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                설명 (선택)
              </label>
              <input
                type="text"
                value={description}
                disabled={isSubmitting}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="플레이리스트 메모나 분위기"
                className="w-full px-3.5 py-2 text-sm rounded-xl bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-[var(--brand-accent)] min-h-[42px]"
              />
            </div>
            <div>
              <span className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                표지
              </span>
              <input
                ref={coverInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleCustomCoverFile}
              />
              <div className="flex items-center gap-2">
                {STUDIO_COVERS.map((img) => (
                  <button
                    key={img}
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setCoverUrl(img)}
                    className={`w-10 h-10 rounded-lg overflow-hidden border-2 transition-all ${
                      coverUrl === img
                        ? 'border-[var(--brand-accent)] scale-105'
                        : 'border-transparent opacity-65 hover:opacity-100'
                    }`}
                  >
                    <img src={img} alt="기본 표지 옵션" className="w-full h-full object-cover" />
                  </button>
                ))}
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => coverInputRef.current?.click()}
                  title="직접 표지 이미지 설정"
                  aria-label="직접 표지 이미지 설정"
                  className={`relative w-10 h-10 rounded-lg overflow-hidden border-2 flex items-center justify-center transition-all ${
                    customCoverUrl && coverUrl === customCoverUrl
                      ? 'border-[var(--brand-accent)] scale-105'
                      : 'border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-[#0B0D10] text-zinc-600 dark:text-zinc-300 hover:border-[var(--brand-accent)] hover:text-[var(--brand-accent)]'
                  }`}
                >
                  {customCoverUrl ? (
                    <>
                      <img
                        src={customCoverUrl}
                        alt="사용자 지정 표지"
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute inset-0 bg-black/35 flex items-center justify-center text-white">
                        <Camera className="w-4 h-4" />
                      </span>
                    </>
                  ) : (
                    <Camera className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Song Selector from Previous Links & Library (not required in theme_prompt mode) */}
          {creationMode !== 'theme_prompt' && (
            <div className="space-y-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  <Sparkles className="w-4 h-4 text-[var(--brand-accent)]" />
                  <span>
                    {creationMode === 'similar_expand'
                      ? `유사 곡 추천의 기준이 될 노래 선택 (${selectedIds.size}곡 선택됨)`
                      : `플레이리스트에 넣을 기존 곡 선택 (${selectedIds.size}곡 선택됨)`}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={selectAllVisible}
                    className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    표시된 곡 전체 선택
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={clearSelection}
                    className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    선택 해제
                  </button>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={filterText}
                    disabled={isSubmitting}
                    onChange={(e) => setFilterText(e.target.value)}
                    placeholder="보관된 곡 제목 또는 아티스트 필터"
                    className="w-full pl-9 pr-3 py-2 text-xs rounded-lg bg-zinc-50 dark:bg-[#0B0D10] border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 min-h-[40px]"
                  />
                </div>

                <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 overflow-x-auto">
                  {[
                    {id: 'all', label: '전체'},
                    {id: 'links', label: '추가했던 링크'},
                    {id: 'youtube', label: 'YouTube'},
                    {id: 'youtube_music', label: 'YT Music'},
                    {id: 'melon', label: 'Melon'},
                    {id: 'spotify', label: 'Spotify'},
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => setPlatformFilter(tab.id)}
                      className={`px-2.5 py-1 text-xs rounded-md whitespace-nowrap shrink-0 transition-colors ${
                        platformFilter === tab.id
                          ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium shadow-sm'
                          : 'text-zinc-600 dark:text-zinc-400'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {tracks.length === 0 ? (
                <div className="py-8 px-4 text-center rounded-xl border border-dashed border-zinc-300 dark:border-zinc-800 space-y-3">
                  <p className="text-sm text-zinc-500 dark:text-zinc-400">
                    아직 저장된 곡이 없습니다. 먼저 링크·검색으로 곡을 추가하거나, 곡 없이 원하는 테마만으로 바로 만들어 보세요.
                  </p>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => handleModeSwitch('theme_prompt')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)]"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    아무 곡 없이 테마만으로 바로 만들기
                  </button>
                </div>
              ) : filteredTracks.length === 0 ? (
                <div className="py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                  조건에 맞는 곡이 없습니다.
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800/80 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-[#0B0D10]">
                  {filteredTracks.map((track) => {
                    const checked = selectedIds.has(track.id);
                    return (
                      <button
                        key={track.id}
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => toggleTrack(track.id)}
                        className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-zinc-100/70 dark:hover:bg-zinc-900/70 transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                              checked
                                ? 'bg-[var(--brand-accent)] border-[var(--brand-accent)] text-[var(--brand-accent-fg)]'
                                : 'border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900'
                            }`}
                          >
                            {checked && <Check className="w-3.5 h-3.5" />}
                          </span>
                          <img
                            src={isSafeDisplayUrl(track.artworkUrl) ? track.artworkUrl : pickStudioCover(track.title)}
                            alt={track.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              if (e.currentTarget.dataset.fallbackApplied) return;
                              e.currentTarget.dataset.fallbackApplied = '1';
                              e.currentTarget.src = pickStudioCover(track.title);
                            }}
                            className="w-10 h-10 rounded-md object-cover shrink-0 bg-zinc-200 dark:bg-zinc-800"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                              {track.title}
                            </p>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                              {track.artist} · {getPlatformLabel(track.platform)} ·{' '}
                              <span className="font-mono">{formatDuration(track.durationSec)}</span>
                            </p>
                          </div>
                        </div>
                        {historyTrackIds.has(track.id) && (
                          <span className="text-[11px] text-zinc-500 dark:text-zinc-400 whitespace-nowrap shrink-0">
                            링크 기록
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {submitError && (
            <p className="text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
              {submitError}
            </p>
          )}
        </form>

        {/* Modal Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-6 py-4 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#0E1014]">
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            {isSubmitting
              ? creatingStatus || `맞춤 ${recommendCount}곡 탐색 및 암호화 저장 중...`
              : '생성 후 스와이프로 곡을 빼거나 새로고침으로 재구성할 수 있습니다'}
          </span>
          <div className="flex items-center gap-2.5 self-end sm:self-auto">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-40 min-h-[42px]"
            >
              취소
            </button>
            <button
              type="button"
              disabled={
                isSubmitting ||
                (creationMode === 'theme_prompt'
                  ? themePrompt.trim().length === 0
                  : selectedIds.size === 0)
              }
              onClick={(e) => void handleSubmit(e)}
              className="inline-flex items-center gap-2 px-5 py-2 text-sm font-medium rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] disabled:opacity-40 transition-colors whitespace-nowrap min-h-[42px]"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {creationMode === 'library_only' ? '생성 중...' : `${recommendCount}곡 생성 중...`}
                </>
              ) : creationMode === 'theme_prompt' ? (
                <>
                  <Wand2 className="w-4 h-4" />
                  테마 맞춰 {recommendCount}곡 플리 만들기
                </>
              ) : creationMode === 'similar_expand' ? (
                <>
                  <Sparkles className="w-4 h-4" />
                  비슷한 {recommendCount}곡으로 만들기 ({selectedIds.size}곡 기준)
                </>
              ) : (
                <>
                  <Library className="w-4 h-4" />
                  기존 {selectedIds.size}곡으로만 만들기
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
