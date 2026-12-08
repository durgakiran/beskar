import type { GlideboardPreferences } from './boardPreferences.js';

export interface GlideboardPreferenceStorage {
  load(signal: AbortSignal): Promise<GlideboardPreferences | null>;
  save(changes: GlideboardPreferences, initial?: GlideboardPreferences): Promise<GlideboardPreferences>;
}

const sections = ['snapping', 'cameras', 'creationStyles'] as const;

export function mergeBoardPreferences(base: GlideboardPreferences, patch: GlideboardPreferences): GlideboardPreferences {
  const result = { ...base, ...patch };
  for (const field of sections) {
    if (base[field] && patch[field]) {
      Object.assign(result, { [field]: { ...base[field], ...patch[field] } });
    }
  }
  return result;
}

export function readStoredPreferences(key: string): GlideboardPreferences {
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(key) ?? '{}');
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as GlideboardPreferences;
  } catch {
    // Browser storage may be unavailable or contain an invalid entry.
  }
  return {};
}

export function writeStoredPreferences(key: string, data: GlideboardPreferences): boolean {
  try {
    if (Object.keys(data).length === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export const pendingPreferencesKey = (key: string) => `${key}:pending`;

function removeAcknowledged(current: GlideboardPreferences, sent: GlideboardPreferences): GlideboardPreferences {
  const remaining = { ...current };
  for (const key of Object.keys(sent) as Array<keyof GlideboardPreferences>) {
    if (key === 'snapping' || key === 'cameras' || key === 'creationStyles') {
      const entries: Record<string, unknown> = { ...current[key] };
      for (const [field, value] of Object.entries(sent[key] ?? {})) {
        if (JSON.stringify(entries[field]) === JSON.stringify(value)) delete entries[field];
      }
      if (Object.keys(entries).length) Object.assign(remaining, { [key]: entries });
      else delete remaining[key];
    } else if (current[key] === sent[key]) {
      delete remaining[key];
    }
  }
  return remaining;
}

export function syncBoardPreferences(
  storage: GlideboardPreferenceStorage,
  cacheKey: string,
  initial: GlideboardPreferences,
  onLoaded: (remote: GlideboardPreferences) => void,
) {
  const outboxKey = pendingPreferencesKey(cacheKey);
  const loadAbort = new AbortController();
  let unsaved: GlideboardPreferences | undefined;
  let active = true;
  let loaded = false;
  let busy = false;
  let loading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 2000;
  const pending = () => unsaved ?? readStoredPreferences(outboxKey);
  const storePending = (data: GlideboardPreferences) => {
    unsaved = writeStoredPreferences(outboxKey, data) ? undefined : data;
  };
  const hasChanges = (data: GlideboardPreferences) => Object.keys(data).length > 0;
  const schedule = (delay: number) => {
    if (active) timer ??= setTimeout(flush, delay);
  };

  async function synchronize() {
    if (busy) return;
    busy = true;
    try {
      if (active && !loaded) {
        loading = true;
        const remote = await storage.load(loadAbort.signal);
        loading = false;
        if (active && (remote !== null || !hasChanges(initial))) {
          loaded = true;
          onLoaded(remote ?? {});
        }
      }

      // PATCH merges only unsent fields. The old browser cache is a seed for a
      // missing server row, including when this board closes before GET finishes.
      while (true) {
        const changes = pending();
        const seed = !loaded && hasChanges(initial) ? initial : undefined;
        if (!hasChanges(changes) && (!active || !seed)) break;
        const remote = await storage.save(changes, seed);
        storePending(removeAcknowledged(pending(), changes));
        if (active && !loaded) onLoaded(remote);
        loaded = true;
      }
      retryDelay = 2000;
    } catch (error) {
      if (active && (error as { retryable?: boolean } | null)?.retryable !== false) {
        schedule(retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30000);
      }
    } finally {
      const canceledLoad = !active && loading;
      loading = false;
      busy = false;
      if (canceledLoad && hasChanges(pending())) flush();
    }
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    void synchronize();
  }

  window.addEventListener('online', flush);
  flush();
  return {
    pending,
    flush,
    queue(changes: GlideboardPreferences) {
      storePending(mergeBoardPreferences(pending(), changes));
      writeStoredPreferences(cacheKey, mergeBoardPreferences(readStoredPreferences(cacheKey), changes));
      schedule(600);
    },
    dispose() {
      active = false;
      window.removeEventListener('online', flush);
      loadAbort.abort();
      flush();
    },
  };
}
