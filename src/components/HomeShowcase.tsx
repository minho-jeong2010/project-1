import {
  ChevronRight,
  Disc3,
  Download,
  Link2,
  ListMusic,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Wand2,
} from 'lucide-react';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import homeMixFocusImg from '../assets/images/home_mix_focus_1795495921784.jpg';
import homeMixNightdriveImg from '../assets/images/home_mix_nightdrive_1795495921796.jpg';
import homeRadioKpopImg from '../assets/images/home_radio_kpop_1795495923555.jpg';
import type {CustomPlaylist, PlaylistCreationMode, SearchCandidate, TrackMetadata} from '../types';
import {formatDuration, isSafeDisplayUrl, pickStudioCover} from '../utils/format';

interface HomeShowcaseProps {
  vaultTracks: TrackMetadata[];
  playlists: CustomPlaylist[];
  currentTrackId: string | null;
  isPlaying: boolean;
  creatingStatus: string | null;
  onPlayTrack: (trackId: string, queueIds?: string[]) => void;
  onPlayPlaylist: (playlist: CustomPlaylist) => void;
  onOpenPlaylistTab: (playlistId: string) => void;
  onOpenTab: (tab: 'playlists' | 'vault' | 'add' | 'security') => void;
  onOpenAddMode: (mode: 'link' | 'search' | 'file') => void;
  onOpenBuilder: (mode?: PlaylistCreationMode) => void;
  onQuickSaveAndPlayCandidate: (candidate: SearchCandidate) => Promise<void>;
  onLaunchThemePlaylist: (name: string, themePrompt: string, coverUrl: string) => Promise<void>;
  onDownloadStandaloneHtml: () => void;
  onDownloadGithubZip: () => void;
  downloadingStandaloneHtml?: boolean;
  downloadingGithubZip?: boolean;
}

interface MoodOption {
  id: string;
  label: string;
  subtitle: string;
  searchQuery: string;
  themePrompt: string;
}

const MOOD_OPTIONS: MoodOption[] = [
  {
    id: 'all',
    label: '전체',
    subtitle: '최신 인기곡 · 지금 많이 듣는 트렌딩 베스트',
    searchQuery: 'HOME SWEET HOME like JENNIE REBEL HEART APT.',
    themePrompt: '최신 인기 K-Pop & 글로벌 트렌딩 베스트',
  },
  {
    id: 'latest',
    label: '최신',
    subtitle: '올라온 지 2개월 미만 · 최근 업로드된 신곡 & 뮤비만',
    searchQuery: 'Official MV 신곡',
    themePrompt: '올라온 지 2개월 미만 최신 업로드 신곡 및 공식 뮤직비디오 모음',
  },
  {
    id: 'podcast',
    label: '팟캐스트',
    subtitle: '라디오 감성 · 어쿠스틱 토크 · 스토리',
    searchQuery: '토크 라디오 어쿠스틱 라이브 스토리',
    themePrompt: '이야기하듯 편안하게 듣는 라디오 스타일 감성 어쿠스틱 토크 믹스',
  },
  {
    id: 'happy',
    label: '행복한 기분',
    subtitle: '미소 지어지는 밝고 경쾌한 사운드',
    searchQuery: '세븐틴 파이팅 해야지 부석순 투바투',
    themePrompt: '기분 좋아지고 미소 지어지는 밝고 경쾌한 팝 & K-Pop',
  },
  {
    id: 'workout',
    label: '운동',
    subtitle: '러닝과 웨이트에 어울리는 강한 비트',
    searchQuery: '에스파 르세라핌 운동 비트 팝',
    themePrompt: '러닝과 헬스에 어울리는 강렬한 비트 음악',
  },
  {
    id: 'energy',
    label: '에너지 충전',
    subtitle: '텐션을 끌어올리는 업템포 팝 & 록',
    searchQuery: 'Imagine Dragons Enemy BTS 다이너마이트',
    themePrompt: '에너지 충전되는 신나는 업템포 팝 & 록',
  },
  {
    id: 'chill',
    label: '휴식',
    subtitle: '편안하게 쉬면서 듣는 감성 R&B',
    searchQuery: '백예린 크러쉬 어쿠스틱 R&B',
    themePrompt: '편안하게 쉬면서 듣는 감성 R&B와 어쿠스틱',
  },
  {
    id: 'commute',
    label: '출퇴근길',
    subtitle: '산뜻한 밴드 사운드와 시티팝',
    searchQuery: 'DAY6 한 페이지가 될 수 있게 잔나비',
    themePrompt: '출퇴근길 듣기 좋은 청량한 밴드와 시티팝',
  },
  {
    id: 'focus',
    label: '집중',
    subtitle: '공부와 작업 몰입용 피아노 · 연주곡',
    searchQuery: 'Lo-fi chill piano instrumental study',
    themePrompt: '공부와 집중을 돕는 잔잔한 로파이 & 피아노 연주곡',
  },
  {
    id: 'romance',
    label: '로맨스',
    subtitle: '설레는 순간을 채우는 달달한 러브송',
    searchQuery: '성시경 멜로망스 10CM 달달한 노래',
    themePrompt: '설레는 분위기 연출하는 로맨틱 인디 & 발라드',
  },
  {
    id: 'sleep',
    label: '잠자기',
    subtitle: '하루 끝을 달래는 잔잔한 자장가 · 발라드',
    searchQuery: '아이유 밤편지 수면 피아노 잔잔한 자장가',
    themePrompt: '잠들기 전 마음을 차분하게 가라앉히는 잔잔한 수면 피아노와 발라드',
  },
  {
    id: 'sad',
    label: '슬픔',
    subtitle: '혼자 조용히 빠져드는 깊은 이별 발라드',
    searchQuery: '박효신 폴킴 정승환 이별 발라드',
    themePrompt: '비 오는 날 혼자 듣기 좋은 깊은 감성의 한국 이별 발라드',
  },
  {
    id: 'party',
    label: '파티',
    subtitle: '분위기를 띄우는 신나는 댄스 · 페스티벌',
    searchQuery: 'Bruno Mars Dua Lipa PSY 댄스 파티',
    themePrompt: '친구들과 즐기는 신나는 댄스 팝 & 파티 일렉트로닉',
  },
];

const GENRE_OPTIONS: MoodOption[] = [
  {
    id: 'genre_pop',
    label: '팝 · Pop',
    subtitle: '글로벌 차트 인기 팝 & 올타임 히트곡',
    searchQuery: 'The Weeknd Taylor Swift Dua Lipa Bruno Mars',
    themePrompt: '글로벌 인기 팝송 히트곡 베스트 플레이리스트',
  },
  {
    id: 'genre_jpop',
    label: '제이팝 · J-Pop',
    subtitle: 'YOASOBI · Kenshi Yonezu · Ado · Fujii Kaze',
    searchQuery: 'YOASOBI Kenshi Yonezu Ado Fujii Kaze J-Pop',
    themePrompt: '요즘 인기 있는 제이팝 J-Pop 대표 명곡 플레이리스트',
  },
  {
    id: 'genre_vocaloid',
    label: '보컬로이드',
    subtitle: '하츠네 미쿠 · DECO*27 · 피노키오피 · 메스머라이저',
    searchQuery: 'Hatsune Miku DECO*27 PinocchioP Kanaria Vocaloid 보컬로이드',
    themePrompt: '하츠네 미쿠 대표 명곡부터 최신 인기곡까지 보컬로이드(Vocaloid) 추천 플레이리스트',
  },
  {
    id: 'genre_punk',
    label: '펑크 · 록',
    subtitle: '시원한 기타 리프의 팝 펑크 & 얼터너티브 록',
    searchQuery: 'Green Day Blink-182 Avril Lavigne Paramore',
    themePrompt: '짜릿한 에너지의 팝 펑크 & 록 명곡 플레이리스트',
  },
  {
    id: 'genre_funk',
    label: '펑크 · 그루브',
    subtitle: '베이스 리듬이 살아있는 펑크(Funk) & 디스코',
    searchQuery: 'Earth Wind Fire Jamiroquai Daft Punk Bruno Mars',
    themePrompt: '그루브 넘치는 펑크(Funk)와 디스코 명곡 플레이리스트',
  },
  {
    id: 'genre_kpop',
    label: 'K-Pop',
    subtitle: '트렌디한 케이팝 대표 히트 트랙',
    searchQuery: 'NewJeans aespa IVE BTS SEVENTEEN',
    themePrompt: '지금 가장 핫한 K-Pop 히트곡 모음',
  },
  {
    id: 'genre_hiphop',
    label: '힙합 · 랩',
    subtitle: '묵직한 비트와 플로우의 국내외 힙합',
    searchQuery: 'Kendrick Lamar Travis Scott ZICO DPR LIVE',
    themePrompt: '감각적인 국내외 힙합 & 랩 트랙 플레이리스트',
  },
  {
    id: 'genre_rnb',
    label: 'R&B · 네오 소울',
    subtitle: '부드러운 보컬과 세련된 소울 그루브',
    searchQuery: 'Frank Ocean SZA Daniel Caesar 백예린 크러쉬',
    themePrompt: '감성적인 R&B와 네오 소울 명곡 플레이리스트',
  },
  {
    id: 'genre_citypop',
    label: '시티팝 · 레트로',
    subtitle: '네온 불빛 아래 달리는 도심 감성 시티팝',
    searchQuery: 'Mariya Takeuchi Miki Matsubara 유키카 시티팝',
    themePrompt: '밤 드라이브에 어울리는 도심 감성 시티팝 & 레트로',
  },
  {
    id: 'genre_edm',
    label: '일렉트로닉 · EDM',
    subtitle: '신스 사운드와 드롭이 터지는 일렉트로닉',
    searchQuery: 'Avicii Zedd Calvin Harris Peggy Gou EDM',
    themePrompt: '페스티벌 분위기의 일렉트로닉 & EDM 하우스 믹스',
  },
  {
    id: 'genre_jazz',
    label: '재즈 · 어쿠스틱',
    subtitle: '카페처럼 포근한 보컬 재즈 & 기타 선율',
    searchQuery: 'Chet Baker Laufey Norah Jones 적재 재즈',
    themePrompt: '편안하게 빠져드는 보컬 재즈 & 어쿠스틱 명곡',
  },
];

const ALL_GENRE_OPTION: MoodOption = {
  id: 'all',
  label: '전체 장르',
  subtitle: '모든 장르 베스트 사운드',
  searchQuery: '뉴진스 아이유 The Weeknd YOASOBI',
  themePrompt: '다양한 장르 베스트 추천',
};

const GENRE_FILTER_OPTIONS: MoodOption[] = [ALL_GENRE_OPTION, ...GENRE_OPTIONS];

interface FeaturedMixPreset {
  id: string;
  title: string;
  subtitle: string;
  themePrompt: string;
  coverUrl: string;
}

const FEATURED_MIXES: FeaturedMixPreset[] = [
  {
    id: 'mix-nightdrive',
    title: '새벽 도시 드라이브 믹스',
    subtitle: '밤 공기 · 시티팝 · 감성 R&B',
    themePrompt: '새벽 드라이브에 어울리는 감각적인 시티팝과 몽환적 R&B',
    coverUrl: homeMixNightdriveImg,
  },
  {
    id: 'mix-focus',
    title: '깊은 몰입을 위한 바이닐 사운드',
    subtitle: '로파이 · 재즈 · 어쿠스틱 인스트루멘탈',
    themePrompt: '공부와 작업 몰입을 돕는 따뜻한 로파이 재즈와 피아노 연주곡',
    coverUrl: homeMixFocusImg,
  },
  {
    id: 'mix-stage',
    title: '스튜디오 라이브 & 록 에너지',
    subtitle: '밴드 사운드 · 팝 록 · OST',
    themePrompt: '강렬한 밴드 사운드와 에너지 넘치는 아레나 팝 록',
    coverUrl: homeRadioKpopImg,
  },
];

function normalizeKey(title: string, artist: string): string {
  return `${title} ${artist}`
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9가-힣ぁ-んァ-ヶ一-龠]/g, '')
    .trim();
}

const HOME_CLIENT_CACHE_KEY = 'sona_home_categories_cache_v5';
const HOME_CLIENT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function readClientHomeCache(): Record<string, SearchCandidate[]> {
  try {
    const raw = localStorage.getItem(HOME_CLIENT_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as {
      expiresAt?: number;
      categories?: Record<string, SearchCandidate[]>;
    };
    if (!parsed?.categories || typeof parsed.expiresAt !== 'number' || parsed.expiresAt <= Date.now()) {
      return {};
    }
    return parsed.categories;
  } catch {
    return {};
  }
}

function writeClientHomeCache(categories: Record<string, SearchCandidate[]>): void {
  try {
    localStorage.setItem(
      HOME_CLIENT_CACHE_KEY,
      JSON.stringify({expiresAt: Date.now() + HOME_CLIENT_CACHE_TTL_MS, categories}),
    );
  } catch {
    // ignore quota errors
  }
}

export const HomeShowcase: React.FC<HomeShowcaseProps> = ({
  vaultTracks,
  playlists,
  currentTrackId,
  isPlaying,
  creatingStatus,
  onPlayTrack,
  onPlayPlaylist,
  onOpenPlaylistTab,
  onOpenTab,
  onOpenAddMode,
  onOpenBuilder,
  onQuickSaveAndPlayCandidate,
  onLaunchThemePlaylist,
  onDownloadStandaloneHtml,
  onDownloadGithubZip,
  downloadingStandaloneHtml = false,
  downloadingGithubZip = false,
}) => {
  const initialCachedCategories = useMemo(() => readClientHomeCache(), []);
  const [selectedMoodId, setSelectedMoodId] = useState<string>('all');
  const [selectedGenreId, setSelectedGenreId] = useState<string>('all');
  const [discoverItems, setDiscoverItems] = useState<SearchCandidate[]>(
    () => initialCachedCategories.all || [],
  );
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [discoverError, setDiscoverError] = useState('');
  const [overviewMap, setOverviewMap] = useState<Record<string, SearchCandidate[]>>(
    () => initialCachedCategories,
  );
  const [moodsOverviewLoading, setMoodsOverviewLoading] = useState(
    () => !initialCachedCategories.all?.length,
  );
  const [genresOverviewLoading, setGenresOverviewLoading] = useState(
    () => !initialCachedCategories.genre_pop?.length,
  );
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [savingCandidateId, setSavingCandidateId] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const moodCacheRef = useRef<Record<string, SearchCandidate[]>>({...initialCachedCategories});
  const overviewRef = useRef<Record<string, SearchCandidate[]>>({...initialCachedCategories});
  const activeKeyRef = useRef<string>('all');
  const quickPicksSectionRef = useRef<HTMLElement | null>(null);
  const reqSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const selectedMood = useMemo(
    () => MOOD_OPTIONS.find((m) => m.id === selectedMoodId) || MOOD_OPTIONS[0],
    [selectedMoodId],
  );

  const selectedGenre = useMemo(
    () => GENRE_FILTER_OPTIONS.find((g) => g.id === selectedGenreId) || ALL_GENRE_OPTION,
    [selectedGenreId],
  );

  const activeSelection = useMemo(() => {
    const hasMood = selectedMood.id !== 'all';
    const hasGenre = selectedGenre.id !== 'all';
    if (hasMood && hasGenre) {
      return {
        key: `${selectedMood.id}__${selectedGenre.id}`,
        heading: `${selectedMood.label} · ${selectedGenre.label} 추천곡`,
        subtitle: `${selectedMood.label} 분위기에 어울리는 ${selectedGenre.label} 맞춤 추천`,
        mixLabel: `${selectedMood.label} ${selectedGenre.label}`,
        themePrompt: `${selectedMood.label} 분위기에 딱 맞는 ${selectedGenre.label} 장르 추천곡 (${selectedMood.themePrompt})`,
        searchQuery: `${selectedMood.searchQuery} ${selectedGenre.searchQuery}`,
        isFiltered: true,
      };
    }
    if (hasGenre) {
      return {
        key: selectedGenre.id,
        heading: `${selectedGenre.label} 추천곡`,
        subtitle: `${selectedGenre.label} 추천곡 · ${selectedGenre.subtitle}`,
        mixLabel: selectedGenre.label,
        themePrompt: selectedGenre.themePrompt,
        searchQuery: selectedGenre.searchQuery,
        isFiltered: true,
      };
    }
    if (hasMood) {
      return {
        key: selectedMood.id,
        heading: `${selectedMood.label} 추천곡`,
        subtitle: `${selectedMood.label} 추천곡 · ${selectedMood.subtitle}`,
        mixLabel: selectedMood.label,
        themePrompt: selectedMood.themePrompt,
        searchQuery: selectedMood.searchQuery,
        isFiltered: true,
      };
    }
    return {
      key: 'all',
      heading: '전체 · 최신 인기 & 빠른 선곡',
      subtitle: vaultTracks.length > 0 ? '내 보관함 및 최신 인기 추천 트랙' : selectedMood.subtitle,
      mixLabel: '전체',
      themePrompt: selectedMood.themePrompt,
      searchQuery: selectedMood.searchQuery,
      isFiltered: false,
    };
  }, [selectedMood, selectedGenre, vaultTracks.length]);

  activeKeyRef.current = activeSelection.key;

  const loadSelectionCatalog = useCallback(
    async (
      moodId: string,
      genreId: string,
      selectionKey: string,
      themePrompt: string,
      searchQuery: string,
      forceRefresh = false,
    ) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const seq = ++reqSeqRef.current;

      const cached = moodCacheRef.current[selectionKey] || overviewRef.current[selectionKey];
      if (!forceRefresh && cached && cached.length >= 6) {
        moodCacheRef.current[selectionKey] = cached;
        setDiscoverItems(cached);
        setDiscoverError('');
        setDiscoverLoading(false);
        return;
      }

      const hasPartial = Boolean(!forceRefresh && cached && cached.length > 0);
      if (hasPartial && cached) {
        setDiscoverItems(cached);
        setDiscoverLoading(false);
      } else {
        setDiscoverLoading(true);
      }
      setDiscoverError('');

      try {
        let cleaned: SearchCandidate[] = [];
        const params = new URLSearchParams({mood: moodId, genre: genreId});
        if (forceRefresh) params.set('refresh', '1');
        const catResp = await fetch(`/api/home-category-tracks?${params.toString()}`, {
          signal: controller.signal,
        });
        if (catResp.ok) {
          const catData = (await catResp.json()) as {items?: SearchCandidate[]};
          cleaned = (Array.isArray(catData.items) ? catData.items : [])
            .filter((item) => item.title && item.artist)
            .slice(0, 10);
        }
        if (cleaned.length === 0) {
          const resp = await fetch('/api/recommend-by-theme', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({theme: themePrompt, count: 10}),
            signal: controller.signal,
          });
          if (resp.ok) {
            const data = (await resp.json()) as {items?: SearchCandidate[]};
            cleaned = (Array.isArray(data.items) ? data.items : [])
              .filter((item) => item.title && item.artist)
              .slice(0, 10);
          }
        }
        if (cleaned.length === 0) {
          const fallbackResp = await fetch(
            `/api/search-music?q=${encodeURIComponent(searchQuery)}`,
            {signal: controller.signal},
          );
          if (fallbackResp.ok) {
            const fallbackData = (await fallbackResp.json()) as {items?: SearchCandidate[]};
            cleaned = (Array.isArray(fallbackData.items) ? fallbackData.items : [])
              .filter((item) => item.title && item.artist)
              .slice(0, 10);
          }
        }
        if (seq !== reqSeqRef.current) return;
        if (cleaned.length > 0) {
          moodCacheRef.current[selectionKey] = cleaned;
          overviewRef.current[selectionKey] = cleaned;
          setDiscoverItems(cleaned);
          setOverviewMap((prev) => {
            const next = {...prev, [selectionKey]: cleaned};
            writeClientHomeCache(next);
            return next;
          });
        } else if (!hasPartial) {
          setDiscoverError('실시간 추천곡을 잠시 불러오지 못했습니다. 다시 시도해 주세요.');
        }
      } catch (err) {
        if (controller.signal.aborted || seq !== reqSeqRef.current) return;
        if (!hasPartial) {
          setDiscoverError(
            err instanceof Error ? err.message : '추천 음악을 불러오는 중 오류가 발생했습니다.',
          );
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setDiscoverLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadSelectionCatalog(
      selectedMood.id,
      selectedGenre.id,
      activeSelection.key,
      activeSelection.themePrompt,
      activeSelection.searchQuery,
    );
  }, [
    selectedMood.id,
    selectedGenre.id,
    activeSelection.key,
    activeSelection.themePrompt,
    activeSelection.searchQuery,
    loadSelectionCatalog,
  ]);

  const applyOverviewBatch = useCallback(
    (categories: Record<string, SearchCandidate[]>, forceReplace = false) => {
      const merged: Record<string, SearchCandidate[]> = {...overviewRef.current};
      for (const [catId, list] of Object.entries(categories)) {
        if (Array.isArray(list) && list.length > 0) {
          merged[catId] = list;
          moodCacheRef.current[catId] = list;
        }
      }
      overviewRef.current = merged;
      setOverviewMap(merged);
      writeClientHomeCache(merged);

      const currentActive = activeKeyRef.current;
      if (merged[currentActive]?.length) {
        setDiscoverItems((prev) =>
          forceReplace || prev.length < 6 ? merged[currentActive] : prev,
        );
        setDiscoverLoading(false);
        setDiscoverError('');
      }
    },
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;

    fetch('/api/home-categories-overview?group=moods&limit=10')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: {categories?: Record<string, SearchCandidate[]>} | null) => {
        if (cancelled || !data?.categories) return;
        applyOverviewBatch(data.categories, false);
      })
      .catch(() => {
        // ignore background overview error; per-category fetch handles fallback
      })
      .finally(() => {
        if (!cancelled) setMoodsOverviewLoading(false);
      });

    fetch('/api/home-categories-overview?group=genres&limit=10')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: {categories?: Record<string, SearchCandidate[]>} | null) => {
        if (cancelled || !data?.categories) return;
        applyOverviewBatch(data.categories, false);
      })
      .catch(() => {
        // ignore background overview error; per-category fetch handles fallback
      })
      .finally(() => {
        if (!cancelled) setGenresOverviewLoading(false);
      });

    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, [applyOverviewBatch]);

  const handleRefreshAll = useCallback(async () => {
    if (refreshingAll) return;
    setRefreshingAll(true);
    try {
      try {
        localStorage.removeItem(HOME_CLIENT_CACHE_KEY);
      } catch {
        // ignore storage error
      }
      const comboRefreshPromise =
        selectedMood.id !== 'all' && selectedGenre.id !== 'all'
          ? loadSelectionCatalog(
              selectedMood.id,
              selectedGenre.id,
              activeSelection.key,
              activeSelection.themePrompt,
              activeSelection.searchQuery,
              true,
            )
          : Promise.resolve();

      await Promise.all([
        comboRefreshPromise,
        fetch('/api/home-categories-overview?group=moods&limit=10&refresh=1')
          .then((r) => (r.ok ? r.json() : null))
          .then((data: {categories?: Record<string, SearchCandidate[]>} | null) => {
            if (!mountedRef.current || !data?.categories) return;
            applyOverviewBatch(data.categories, true);
          })
          .catch(() => {}),
        fetch('/api/home-categories-overview?group=genres&limit=10&refresh=1')
          .then((r) => (r.ok ? r.json() : null))
          .then((data: {categories?: Record<string, SearchCandidate[]>} | null) => {
            if (!mountedRef.current || !data?.categories) return;
            applyOverviewBatch(data.categories, true);
          })
          .catch(() => {}),
      ]);
    } finally {
      if (mountedRef.current) {
        setRefreshingAll(false);
      }
    }
  }, [
    refreshingAll,
    applyOverviewBatch,
    selectedMood.id,
    selectedGenre.id,
    activeSelection.key,
    activeSelection.themePrompt,
    activeSelection.searchQuery,
    loadSelectionCatalog,
  ]);

  const savedByKey = useMemo(() => {
    const map = new Map<string, TrackMetadata>();
    for (const t of vaultTracks) {
      map.set(normalizeKey(t.title, t.artist), t);
    }
    return map;
  }, [vaultTracks]);

  // Quick Picks grid ("빠른 선곡"): combines saved tracks + live discovered tracks without duplicates
  const quickPickCards = useMemo(() => {
    type QuickPickEntry =
      | {
          key: string;
          kind: 'saved';
          id: string;
          title: string;
          artist: string;
          artworkUrl: string;
          durationSec: number;
          track: TrackMetadata;
        }
      | {
          key: string;
          kind: 'discover';
          id: string;
          title: string;
          artist: string;
          artworkUrl: string;
          durationSec: number;
          publishedText?: string;
          candidate: SearchCandidate;
        };

    const result: QuickPickEntry[] = [];
    const seen = new Set<string>();

    if (selectedMoodId === 'all' && selectedGenreId === 'all') {
      for (const t of vaultTracks.slice(0, 6)) {
        const key = normalizeKey(t.title, t.artist);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          key,
          kind: 'saved',
          id: t.id,
          title: t.title,
          artist: t.artist,
          artworkUrl: t.artworkUrl,
          durationSec: t.durationSec,
          track: t,
        });
      }
    }

    for (const cand of discoverItems) {
      const key = normalizeKey(cand.title, cand.artist);
      if (seen.has(key)) continue;
      seen.add(key);
      const savedMatch = savedByKey.get(key);
      if (savedMatch) {
        result.push({
          key,
          kind: 'saved',
          id: savedMatch.id,
          title: savedMatch.title,
          artist: savedMatch.artist,
          artworkUrl: savedMatch.artworkUrl || cand.artworkUrl,
          durationSec: savedMatch.durationSec,
          track: savedMatch,
        });
      } else {
        result.push({
          key,
          kind: 'discover',
          id: cand.id,
          title: cand.title,
          artist: cand.artist,
          artworkUrl: cand.artworkUrl,
          durationSec: cand.durationSec,
          publishedText: cand.publishedText,
          candidate: cand,
        });
      }
      if (result.length >= 10) break;
    }

    return result;
  }, [selectedMoodId, selectedGenreId, vaultTracks, discoverItems, savedByKey]);

  const markImageBroken = (key: string) => {
    setBrokenImages((prev) => (prev[key] ? prev : {...prev, [key]: true}));
  };

  const resolveSafeCover = (key: string, url?: string, fallbackSeed = 'Music') => {
    if (!brokenImages[key] && url && (isSafeDisplayUrl(url) || url.startsWith('/assets/') || url.startsWith('data:'))) {
      return url;
    }
    return pickStudioCover(fallbackSeed);
  };

  const handleTriggerDiscoverPick = async (cand: SearchCandidate) => {
    if (savingCandidateId) return;
    setSavingCandidateId(cand.id);
    try {
      await onQuickSaveAndPlayCandidate(cand);
    } finally {
      setSavingCandidateId(null);
    }
  };

  return (
    <div className="space-y-8 pb-6">
      {/* 1. Independent Mood / Activity & Genre Filter Rows (combinable) */}
      <section aria-label="무드 및 장르별 필터" className="space-y-4">
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 overflow-x-auto pb-1 -mx-1 px-1">
            <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 px-1.5 whitespace-nowrap shrink-0">
              기분
            </span>
            {MOOD_OPTIONS.map((mood) => {
              const active = mood.id === selectedMoodId;
              return (
                <button
                  key={mood.id}
                  type="button"
                  onClick={() => setSelectedMoodId(mood.id)}
                  aria-pressed={active}
                  className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                    active
                      ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] font-semibold'
                      : 'bg-zinc-200/75 dark:bg-[#191D26] text-zinc-800 dark:text-zinc-200 hover:bg-zinc-300/70 dark:hover:bg-[#232834]'
                  }`}
                >
                  {mood.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 -mx-1 px-1">
            <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 px-1.5 whitespace-nowrap shrink-0">
              장르
            </span>
            {GENRE_FILTER_OPTIONS.map((genre) => {
              const active = genre.id === selectedGenreId;
              return (
                <button
                  key={genre.id}
                  type="button"
                  onClick={() => setSelectedGenreId(genre.id)}
                  aria-pressed={active}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                    active
                      ? 'border-[var(--brand-accent)] bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] font-semibold'
                      : 'border-zinc-200/90 dark:border-zinc-800 bg-white/75 dark:bg-[#131720] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-[#1D222E]'
                  }`}
                >
                  {genre.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 2. YouTube Music Style "빠른 선곡" Grid */}
      <section ref={quickPicksSectionRef} aria-label="빠른 선곡" className="space-y-3.5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {activeSelection.subtitle}
            </p>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
              {activeSelection.heading}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeSelection.isFiltered && (
              <button
                type="button"
                disabled={Boolean(creatingStatus)}
                onClick={() =>
                  void onLaunchThemePlaylist(
                    `${activeSelection.mixLabel} 추천 믹스`,
                    activeSelection.themePrompt,
                    resolveSafeCover(
                      `moodcover-${activeSelection.key}`,
                      quickPickCards[0]?.artworkUrl,
                      activeSelection.mixLabel,
                    ),
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] min-h-[38px] whitespace-nowrap disabled:opacity-60"
              >
                <Play className="w-3.5 h-3.5" />
                {activeSelection.mixLabel} 플리 재생
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                void loadSelectionCatalog(
                  selectedMood.id,
                  selectedGenre.id,
                  activeSelection.key,
                  activeSelection.themePrompt,
                  activeSelection.searchQuery,
                  true,
                )
              }
              disabled={discoverLoading || refreshingAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[38px] whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${discoverLoading ? 'animate-spin' : ''}`} />
              새로 추천
            </button>
            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              disabled={refreshingAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[38px] whitespace-nowrap disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />
              전체 새로고침
            </button>
            <button
              type="button"
              onClick={onDownloadStandaloneHtml}
              disabled={downloadingStandaloneHtml}
              title="프레임워크·빌드 없이 브라우저 더블 클릭으로 바로 실행되는 단일 index.html 내려받기"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-[var(--brand-accent)]/40 bg-[var(--brand-accent-soft)] text-[var(--brand-accent)] hover:opacity-90 min-h-[38px] whitespace-nowrap disabled:opacity-60"
            >
              {downloadingStandaloneHtml ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              index.html 다운로드
            </button>
            {vaultTracks.length > 0 && (
              <button
                type="button"
                onClick={() => onOpenTab('vault')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white min-h-[38px] whitespace-nowrap"
              >
                보관함
                <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {discoverLoading && quickPickCards.length === 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
            {Array.from({length: 5}).map((_, i) => (
              <div
                key={i}
                className="aspect-square rounded-xl bg-zinc-200 dark:bg-zinc-800/70 animate-pulse"
              />
            ))}
          </div>
        ) : discoverError && quickPickCards.length === 0 ? (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-6 flex items-center justify-between gap-4 bg-white dark:bg-[#12161E]">
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{discoverError}</p>
            <button
              type="button"
              onClick={() =>
                void loadSelectionCatalog(
                  selectedMood.id,
                  selectedGenre.id,
                  activeSelection.key,
                  activeSelection.themePrompt,
                  activeSelection.searchQuery,
                  true,
                )
              }
              className="px-4 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] min-h-[40px] whitespace-nowrap"
            >
              다시 불러오기
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
            {quickPickCards.map((card) => {
              const isCurrent = card.kind === 'saved' && currentTrackId === card.id;
              const isSavingThis = card.kind === 'discover' && savingCandidateId === card.id;
              const cover = resolveSafeCover(`qp-${card.id}`, card.artworkUrl, card.title);

              return (
                <button
                  key={card.key}
                  type="button"
                  disabled={Boolean(savingCandidateId)}
                  onClick={() => {
                    if (card.kind === 'saved') {
                      onPlayTrack(
                        card.id,
                        vaultTracks.map((t) => t.id),
                      );
                    } else {
                      void handleTriggerDiscoverPick(card.candidate);
                    }
                  }}
                  className={`group relative aspect-square rounded-xl overflow-hidden text-left border transition-transform active:scale-[0.98] ${
                    isCurrent
                      ? 'border-[var(--brand-accent)] ring-1 ring-[var(--brand-accent)]'
                      : 'border-zinc-200/80 dark:border-zinc-800/70'
                  }`}
                >
                  <img
                    src={cover}
                    alt={`${card.title} - ${card.artist}`}
                    referrerPolicy="no-referrer"
                    onError={() => markImageBroken(`qp-${card.id}`)}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                  <div
                    className="absolute inset-0 bg-gradient-to-t from-black/88 via-black/30 to-transparent"
                    aria-hidden="true"
                  />

                  <div className="absolute top-2.5 right-2.5">
                    <span
                      className={`w-9 h-9 rounded-full flex items-center justify-center shadow-lg transition-all ${
                        isCurrent || isSavingThis
                          ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] opacity-100'
                          : 'bg-black/65 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                      }`}
                    >
                      {isSavingThis ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : isCurrent && isPlaying ? (
                        <Pause className="w-4 h-4" />
                      ) : (
                        <Play className="w-4 h-4 ml-0.5" />
                      )}
                    </span>
                  </div>

                  <div className="absolute inset-x-0 bottom-0 p-3 space-y-0.5">
                    <p className="text-sm font-semibold text-white truncate leading-snug">
                      {card.title}
                    </p>
                    <div className="flex items-center gap-1.5 text-[11px] text-white/75 tabular-nums truncate">
                      <span className="truncate">{card.artist}</span>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0">
                        {isSavingThis
                          ? 'MP3 저장 중'
                          : card.kind === 'saved'
                            ? '보관됨'
                            : card.publishedText
                              ? `${card.publishedText} · ${formatDuration(card.durationSec)}`
                              : formatDuration(card.durationSec)}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Individual YouTube Music-Style Horizontal Recommendation Shelves (Moods + Genres) */}
      {(() => {
        const focusCategory = (categoryId: string, kind: 'mood' | 'genre') => {
          if (kind === 'mood') {
            setSelectedMoodId(categoryId);
            setSelectedGenreId('all');
          } else {
            setSelectedMoodId('all');
            setSelectedGenreId(categoryId);
          }
          quickPicksSectionRef.current?.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          });
        };

        const renderCategoryShelf = (
          category: MoodOption,
          kind: 'mood' | 'genre',
          isLoadingGroup: boolean,
        ) => {
          const items = (overviewMap[category.id] || []).slice(0, 6);
          return (
            <section key={category.id} aria-label={`${category.label} 추천곡`} className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                    {category.subtitle}
                  </p>
                  <h2 className="text-lg sm:text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                    {category.label}
                  </h2>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={Boolean(creatingStatus)}
                    onClick={() =>
                      void onLaunchThemePlaylist(
                        `${category.label} 추천 믹스`,
                        category.themePrompt,
                        resolveSafeCover(
                          `shelf-${category.id}`,
                          items[0]?.artworkUrl,
                          category.label,
                        ),
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap min-h-[34px] disabled:opacity-60"
                  >
                    <Play className="w-3 h-3" />
                    플리 재생
                  </button>
                  <button
                    type="button"
                    onClick={() => focusCategory(category.id, kind)}
                    className="inline-flex items-center gap-0.5 px-2 py-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-[var(--brand-accent)] whitespace-nowrap min-h-[34px]"
                  >
                    더보기
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {isLoadingGroup && items.length === 0 ? (
                <div className="flex gap-3.5 overflow-x-auto pb-1">
                  {Array.from({length: 6}).map((_, idx) => (
                    <div
                      key={idx}
                      className="w-36 sm:w-44 aspect-square rounded-xl bg-zinc-200 dark:bg-zinc-800/70 animate-pulse shrink-0"
                    />
                  ))}
                </div>
              ) : items.length === 0 ? (
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800/80 px-4 py-5 flex items-center justify-between gap-3 bg-white/70 dark:bg-[#12161E]">
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">
                    {category.label} 맞춤 추천곡을 불러올 수 있습니다.
                  </span>
                  <button
                    type="button"
                    onClick={() => focusCategory(category.id, kind)}
                    className="text-xs font-semibold text-[var(--brand-accent)] hover:underline whitespace-nowrap"
                  >
                    {category.label} 곡 보기
                  </button>
                </div>
              ) : (
                <div className="flex gap-3.5 overflow-x-auto pb-1.5 -mx-1 px-1">
                  {items.map((cand) => {
                    const savedMatch = savedByKey.get(normalizeKey(cand.title, cand.artist));
                    const isCurrent = Boolean(savedMatch && currentTrackId === savedMatch.id);
                    const isSavingThis = savingCandidateId === cand.id;
                    const cover = resolveSafeCover(
                      `cat-${category.id}-${cand.id}`,
                      savedMatch?.artworkUrl || cand.artworkUrl,
                      cand.title,
                    );

                    return (
                      <button
                        key={cand.id}
                        type="button"
                        disabled={Boolean(savingCandidateId)}
                        onClick={() => {
                          if (savedMatch) {
                            onPlayTrack(
                              savedMatch.id,
                              vaultTracks.map((t) => t.id),
                            );
                          } else {
                            void handleTriggerDiscoverPick(cand);
                          }
                        }}
                        className={`group relative w-36 sm:w-44 aspect-square rounded-xl overflow-hidden text-left border shrink-0 transition-transform active:scale-[0.98] ${
                          isCurrent
                            ? 'border-[var(--brand-accent)] ring-1 ring-[var(--brand-accent)]'
                            : 'border-zinc-200/80 dark:border-zinc-800/70'
                        }`}
                      >
                        <img
                          src={cover}
                          alt={`${cand.title} - ${cand.artist}`}
                          referrerPolicy="no-referrer"
                          onError={() => markImageBroken(`cat-${category.id}-${cand.id}`)}
                          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                        <div
                          className="absolute inset-0 bg-gradient-to-t from-black/88 via-black/30 to-transparent"
                          aria-hidden="true"
                        />

                        <div className="absolute top-2.5 right-2.5">
                          <span
                            className={`w-8 h-8 rounded-full flex items-center justify-center shadow-lg transition-all ${
                              isCurrent || isSavingThis
                                ? 'bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] opacity-100'
                                : 'bg-black/65 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                            }`}
                          >
                            {isSavingThis ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : isCurrent && isPlaying ? (
                              <Pause className="w-4 h-4" />
                            ) : (
                              <Play className="w-4 h-4 ml-0.5" />
                            )}
                          </span>
                        </div>

                        <div className="absolute inset-x-0 bottom-0 p-3 space-y-0.5">
                          <p className="text-sm font-semibold text-white truncate leading-snug">
                            {cand.title}
                          </p>
                          <div className="flex items-center gap-1.5 text-[11px] text-white/75 tabular-nums truncate">
                            <span className="truncate">{cand.artist}</span>
                            <span aria-hidden="true">·</span>
                            <span className="shrink-0">
                              {isSavingThis
                                ? 'MP3 저장 중'
                                : savedMatch
                                  ? '보관됨'
                                  : cand.publishedText
                                    ? `${cand.publishedText} · ${formatDuration(cand.durationSec)}`
                                    : formatDuration(cand.durationSec)}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        };

        return (
          <div className="space-y-10">
            <div className="space-y-8">
              {MOOD_OPTIONS.filter(
                (m) => !(selectedGenreId === 'all' && m.id === selectedMoodId),
              ).map((mood) => renderCategoryShelf(mood, 'mood', moodsOverviewLoading))}
            </div>

            <div className="space-y-6 pt-4 border-t border-zinc-200/80 dark:border-zinc-800/80">
              <div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  팝 · 제이팝(J-Pop) · 보컬로이드 · 펑크 · 힙합 · R&B · 시티팝 등 다양한 장르
                </p>
                <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                  장르별 추천 음악
                </h2>
              </div>

              <div className="space-y-8">
                {GENRE_OPTIONS.filter(
                  (g) => !(selectedMoodId === 'all' && g.id === selectedGenreId),
                ).map((genre) => renderCategoryShelf(genre, 'genre', genresOverviewLoading))}
              </div>
            </div>
          </div>
        );
      })()}

      {/* 4. YouTube Music Style Featured Wide Cards + User Playlists */}
      <section aria-label="테마 믹스 및 내 플레이리스트" className="space-y-3.5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              상황에 맞춘 스튜디오 에디션 · 클릭 한 번으로 생성 및 재생
            </p>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
              {playlists.length > 0 ? '내 플레이리스트 · 추천 믹스' : '지금 듣기 좋은 추천 믹스'}
            </h2>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {creatingStatus && (
              <div className="flex items-center gap-2 text-xs font-medium text-[var(--brand-accent)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span className="truncate max-w-[220px]">{creatingStatus}</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => onOpenTab('playlists')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white min-h-[38px] whitespace-nowrap"
            >
              전체 플리 보기
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {playlists.slice(0, 3).map((pl) => (
            <div
              key={pl.id}
              className="group rounded-2xl overflow-hidden border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#12161E] flex flex-col"
            >
              <button
                type="button"
                onClick={() => onPlayPlaylist(pl)}
                className="relative aspect-[16/9] w-full overflow-hidden text-left"
              >
                <img
                  src={resolveSafeCover(`mypl-${pl.id}`, pl.coverUrl, pl.name)}
                  alt={pl.name}
                  referrerPolicy="no-referrer"
                  onError={() => markImageBroken(`mypl-${pl.id}`)}
                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                />
                <div
                  className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent"
                  aria-hidden="true"
                />
                <div className="absolute bottom-3 left-3.5 right-3.5 flex items-end justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white truncate">{pl.name}</p>
                    <p className="text-xs text-white/75 tabular-nums truncate">
                      내 맞춤 플레이리스트 · {pl.trackIds.length}곡
                    </p>
                  </div>
                  <span className="w-9 h-9 rounded-full bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] flex items-center justify-center shrink-0 shadow-lg">
                    <Play className="w-4 h-4 ml-0.5" />
                  </span>
                </div>
              </button>
              <div className="px-4 py-2.5 flex items-center justify-between gap-2 border-t border-zinc-200/70 dark:border-zinc-800/70">
                <span className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                  {pl.description || '맞춤 큐레이션 재생목록'}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenPlaylistTab(pl.id)}
                  className="text-xs font-medium text-[var(--brand-accent)] hover:underline whitespace-nowrap shrink-0"
                >
                  편집 · 보기
                </button>
              </div>
            </div>
          ))}

          {FEATURED_MIXES.slice(0, Math.max(1, 3 - Math.min(3, playlists.length))).map((mix) => (
            <button
              key={mix.id}
              type="button"
              disabled={Boolean(creatingStatus)}
              onClick={() => void onLaunchThemePlaylist(mix.title, mix.themePrompt, mix.coverUrl)}
              className="group relative aspect-[16/9] rounded-2xl overflow-hidden border border-zinc-200 dark:border-zinc-800/80 text-left disabled:opacity-60"
            >
              <img
                src={mix.coverUrl}
                alt={mix.title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
              />
              <div
                className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent"
                aria-hidden="true"
              />
              <div className="absolute top-3 left-3.5 flex items-center gap-1.5 text-[11px] font-medium text-white/85">
                <Disc3 className="w-3.5 h-3.5" />
                <span>테마 자동 믹스</span>
              </div>
              <div className="absolute bottom-3 left-3.5 right-3.5 flex items-end justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-base font-bold text-white truncate">{mix.title}</p>
                  <p className="text-xs text-white/75 truncate mt-0.5">{mix.subtitle}</p>
                </div>
                <span className="w-10 h-10 rounded-full bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] flex items-center justify-center shrink-0 shadow-lg">
                  <Play className="w-4 h-4 ml-0.5" />
                </span>
              </div>
            </button>
          ))}
        </div>

        {/* Clean Vault & Studio Shortcut Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <button
            type="button"
            onClick={() => onOpenBuilder('theme_prompt')}
            className="flex items-center justify-between gap-3 p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12161E] hover:border-[var(--brand-accent)]/60 transition-colors text-left min-h-[64px]"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-[var(--brand-accent-soft)] text-[var(--brand-accent)] flex items-center justify-center shrink-0">
                <Wand2 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  테마로 플리 제작
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                  분위기 입력 시 즉시 생성
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => onOpenAddMode('search')}
            className="flex items-center justify-between gap-3 p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12161E] hover:border-[var(--brand-accent)]/60 transition-colors text-left min-h-[64px]"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center justify-center shrink-0">
                <Search className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  음악 검색
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                  곡명 · 아티스트로 바로 찾기
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => onOpenAddMode('link')}
            className="flex items-center justify-between gap-3 p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12161E] hover:border-[var(--brand-accent)]/60 transition-colors text-left min-h-[64px]"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center justify-center shrink-0">
                <Link2 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  링크 추가
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                  유튜브 · 멜론 · 스포티파이 URL
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => onOpenTab('vault')}
            className="flex items-center justify-between gap-3 p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12161E] hover:border-[var(--brand-accent)]/60 transition-colors text-left min-h-[64px]"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 flex items-center justify-center shrink-0">
                <ListMusic className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  MP3 보관함
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate tabular-nums">
                  {vaultTracks.length > 0
                    ? `저장된 ${vaultTracks.length}곡 바로 재생`
                    : '오프라인 암호화 저장 곡 관리'}
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
          </button>
        </div>

        {/* Direct GitHub / Single-File HTML Download Bar on Main Screen */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#12161E]">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              GitHub · Vercel 무빌드 배포 및 단일 파일 실행 (API 포함)
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              React·Vite·npm·package.json 없이 바로 실행되는 <code className="font-mono">index.html</code>과 무빌드 <code className="font-mono">/api/*.js</code> 서버리스 API가 포함된 배포 ZIP을 내려받으세요.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onDownloadStandaloneHtml}
              disabled={downloadingStandaloneHtml}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-[var(--brand-accent)] text-[var(--brand-accent-fg)] hover:bg-[var(--brand-accent-hover)] min-h-[38px] whitespace-nowrap disabled:opacity-60"
            >
              {downloadingStandaloneHtml ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              index.html 다운로드
            </button>
            <button
              type="button"
              onClick={onDownloadGithubZip}
              disabled={downloadingGithubZip}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 min-h-[38px] whitespace-nowrap disabled:opacity-60"
            >
              {downloadingGithubZip ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              GitHub · Vercel ZIP (API 포함)
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
