import type {CurationStrategy, CustomPlaylist, TrackMetadata} from '../types';

export function composeCustomPlaylist(
  selectedTracks: TrackMetadata[],
  strategy: CurationStrategy,
): TrackMetadata[] {
  const list = [...selectedTracks];
  if (list.length <= 1) return list;

  switch (strategy) {
    case 'recent_first':
      return list.sort((a, b) => b.addedAt - a.addedAt);

    case 'energy_rise':
      return list.sort((a, b) => a.durationSec - b.durationSec || a.title.localeCompare(b.title));

    case 'calm_flow':
      return list.sort((a, b) => b.durationSec - a.durationSec || a.title.localeCompare(b.title));

    case 'shuffle': {
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      return list;
    }

    case 'balanced':
    default: {
      // Interleave artists/platforms for smooth listening variety
      const buckets = new Map<string, TrackMetadata[]>();
      for (const t of list) {
        const key = `${t.artist.toLowerCase()}::${t.platform}`;
        const arr = buckets.get(key) || [];
        arr.push(t);
        buckets.set(key, arr);
      }
      const queues = Array.from(buckets.values());
      const result: TrackMetadata[] = [];
      let added = true;
      while (added) {
        added = false;
        for (const q of queues) {
          const next = q.shift();
          if (next) {
            result.push(next);
            added = true;
          }
        }
      }
      return result;
    }
  }
}

export function refreshPlaylistForLibrary(
  playlist: CustomPlaylist,
  libraryTracks: TrackMetadata[],
): {updatedPlaylist: CustomPlaylist; newlyAddedCount: number; removedMissingCount: number} {
  const disliked = new Set(playlist.dislikedTrackIds);
  const libraryMap = new Map(libraryTracks.map((t) => [t.id, t]));

  // Keep existing tracks that are still in library and not disliked
  const existingValidIds = new Set<string>();
  for (const id of playlist.trackIds) {
    if (libraryMap.has(id) && !disliked.has(id)) {
      existingValidIds.add(id);
    }
  }

  // Pull in any newly added songs in library that aren't disliked
  const newTracks = libraryTracks.filter((t) => !existingValidIds.has(t.id) && !disliked.has(t.id));
  const keptTracks = Array.from(existingValidIds)
    .map((id) => libraryMap.get(id)!)
    .filter(Boolean);

  const combined = [...newTracks, ...keptTracks];
  // If user refreshes with same pool, rotate or re-compose smoothly so the playlist feels refreshed
  const nextStrategy: CurationStrategy =
    newTracks.length === 0 && playlist.strategy !== 'shuffle' ? 'balanced' : playlist.strategy;

  let arranged = composeCustomPlaylist(combined, nextStrategy);
  if (
    newTracks.length === 0 &&
    arranged.length > 2 &&
    arranged.every((t, idx) => t.id === playlist.trackIds[idx])
  ) {
    // Produce a fresh sequence when user explicitly clicks refresh
    arranged = composeCustomPlaylist(combined, 'shuffle');
  }

  const removedMissingCount = playlist.trackIds.filter((id) => !libraryMap.has(id)).length;

  return {
    updatedPlaylist: {
      ...playlist,
      trackIds: arranged.map((t) => t.id),
      updatedAt: Date.now(),
    },
    newlyAddedCount: newTracks.length,
    removedMissingCount,
  };
}

export const STRATEGY_LABELS: Record<CurationStrategy, string> = {
  balanced: '균형 믹스',
  energy_rise: '템포 상승 흐름',
  calm_flow: '딥 리스닝 흐름',
  recent_first: '최신 추가순',
  shuffle: '랜덤 믹스',
};
