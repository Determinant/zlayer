import { isRecord } from '@zlayer/contracts';
import type { PersistentRecord } from './record';
import { createPluginFileCache, type PluginFilePolicy, type PluginFileBudget } from './plugin-file-cache';
import { subscribePluginFileChanges } from './plugin-file-events';
import { optionalStorage } from './optional-storage';

export type PluginRecord<T> = PersistentRecord<T> & {
  /** All concurrent writers must use this locked read/change/write path. */
  update(change: (value: T) => T, signal?: AbortSignal): Promise<boolean>;
};

type RecordOptions<T> = {
  version: number;
  fallback: T;
  /** Validates/migrates parsed JSON on restore and before writes; must not write storage. */
  decode(value: unknown): T | undefined;
  encode(value: T): unknown;
  /** Read-only compatibility source. New writes always use the plugin namespace. */
  legacyKey?: string;
};
export type RecordStorage = Pick<Storage, 'getItem' | 'setItem'>;
type UiRetention = { prefix: string; limit: number };

/** Trusted plugins receive a separate key space; local names never select another owner. */
export function createPluginStorage(pluginId: string, legacyUi?: (name: string) => string | undefined,
  options: { previousId?: string; fileBudget?: PluginFileBudget; maxRecordBytes?: number; uiRetention?: UiRetention[] } = {}) {
  const { previousId } = options;
  for (const id of [pluginId, previousId]) {
    if (id !== undefined && !/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`Invalid plugin storage identity: ${id}`);
  }
  const prefix = `zlayer-plugin:${pluginId}:`;
  const previousPrefix = previousId && `zlayer-plugin:${previousId}:`;
  if (options.maxRecordBytes !== undefined && (!Number.isSafeInteger(options.maxRecordBytes) || options.maxRecordBytes <= 0)) {
    throw new Error('Invalid plugin record limit');
  }
  const fits = (value: string) => options.maxRecordBytes === undefined || value.length * 2 <= options.maxRecordBytes;
  for (const rule of options.uiRetention ?? []) {
    if (!rule.prefix || !Number.isSafeInteger(rule.limit) || rule.limit < 1) throw new Error('Invalid UI retention limit');
  }
  const trimmed = new Set<UiRetention>();
  const retention = (name: string) => options.uiRetention?.find(rule => name.startsWith(rule.prefix));
  function lookup(storage: RecordStorage, name: string, legacyKey?: string) {
    const current = storage.getItem(prefix + name);
    const raw = current ?? (previousPrefix ? storage.getItem(previousPrefix + name) : null)
      ?? (legacyKey !== undefined ? storage.getItem(legacyKey) : null);
    return { raw: raw !== null && fits(raw) ? raw : null, legacy: current === null };
  }
  function slot(name: string, legacyKey?: string) {
    if (!name) throw new Error('A plugin record needs a local name');
    const key = prefix + name;
    return { key,
      read(storage: RecordStorage = browserStorage()): string | null {
        return lookup(storage, name, legacyKey).raw;
      },
      write(value: string, storage: RecordStorage = browserStorage()): void {
        if (!fits(value)) throw new Error('Plugin record exceeds its storage limit');
        storage.setItem(key, value);
      },
    };
  }
  function record<T>(name: string, options: RecordOptions<T>): PluginRecord<T> {
    const stored = slot(name), { key } = stored;
    function commit(value: T, storage: Storage): boolean {
      const raw = JSON.stringify(options.encode(value));
      // Validate what a later read actually sees (JSON can change values).
      // Rejected writes must preserve existing data and never trigger eviction.
      if (typeof raw !== 'string' || !fits(raw) || options.decode(JSON.parse(raw)) === undefined) return false;
      const rule = retention(name);
      const prune = rule && (!trimmed.has(rule) || storage.getItem(key) === null);
      stored.write(raw, storage);
      if (prune) {
        pruneUi(storage, prefix, rule, name, legacyUi, previousPrefix);
        trimmed.add(rule);
      }
      return true;
    }
    const write = (value: T) => {
      try { commit(value, browserStorage()); }
      catch { /* Optional persistence must not disable session controls. */ }
    };
    function restore(storage: Storage, migrate: boolean): T {
      // Access errors must reach update(): an unavailable read is not an empty record.
      const { raw, legacy } = lookup(storage, name, options.legacyKey);
      if (raw === null) return options.fallback;
      let saved: unknown;
      try { saved = JSON.parse(raw); } catch { return options.fallback; }
      const value = options.decode(saved);
      if (value === undefined) return options.fallback;
      // Only explicit older envelopes or legacy keys establish a migration.
      // Codecs without a version field must not rewrite shared snapshots on reads.
      if (migrate && (legacy || (isRecord(saved) && saved.version !== undefined && saved.version !== options.version))) write(value);
      return value;
    }
    return { key, version: options.version, write,
      read() {
        try { return restore(browserStorage(), true); } catch { return options.fallback; }
      },
      async update(change, signal = new AbortController().signal) {
        try {
          const locks = globalThis.navigator?.locks;
          if (!locks) return false;
          return await optionalStorage(storageSignal => locks.request(key, { signal: storageSignal }, () => {
            storageSignal.throwIfAborted();
            const storage = browserStorage(), value = change(restore(storage, false));
            storageSignal.throwIfAborted();
            return commit(value, storage);
          }), signal);
        } catch { return false; }
      },
    };
  }
  return {
    pluginId, previousId,
    /** Optional bounded offline browsing files; product validity remains with the plugin. */
    files: (name: string, policy: PluginFilePolicy) => createPluginFileCache(pluginId, name, policy, options.fileBudget),
    subscribeFiles: (listener: () => void) => subscribePluginFileChanges(pluginId, listener),
    /** For coordinated saves/caches with an existing format; failures reach the owner. */
    slot,
    record,
    ui<T>(name: string, fallback: T, valid: (value: unknown) => value is T): PersistentRecord<T> {
      const legacyKey = legacyUi?.(name);
      return record(name, { version: 1, fallback,
        decode: saved => isRecord(saved) && saved.version === 1 && valid(saved.value) ? saved.value : undefined,
        encode: value => ({ version: 1, value: value ?? null,
          ...(retention(name) ? { updatedAt: Date.now() } : {}) }),
        ...(legacyKey === undefined ? {} : { legacyKey }),
      });
    },
  };
}

/** Optional view state only. Prune on first write/new identity, never on every
 * scroll update. Include old UI keys so evicted preferences cannot resurrect. */
function pruneUi(storage: Storage, prefix: string, rule: UiRetention, current: string,
  legacyUi?: (name: string) => string | undefined, previousPrefix?: string): void {
  const entries = new Map<string, { keys: string[]; time: number }>();
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)!;
    let name: string;
    if (key.startsWith(prefix)) name = key.slice(prefix.length);
    else if (previousPrefix && key.startsWith(previousPrefix)) name = key.slice(previousPrefix.length);
    else if (key.startsWith('zlayer-ui:')) {
      name = key.slice('zlayer-ui:'.length);
      if (key !== legacyUi?.(name)) continue;
    } else continue;
    if (!name.startsWith(rule.prefix)) continue;
    let time = 0;
    try {
      const saved: unknown = JSON.parse(storage.getItem(key) ?? 'null');
      if (isRecord(saved) && typeof saved.updatedAt === 'number' && Number.isFinite(saved.updatedAt)) time = saved.updatedAt;
    } catch { /* Corrupt view state is eligible for ordinary eviction. */ }
    const entry = entries.get(name) ?? { keys: [], time: 0 };
    entry.keys.push(key); entry.time = Math.max(entry.time, time);
    entries.set(name, entry);
  }
  const ordered = [...entries].sort(([a, x], [b, y]) => Number(b === current) - Number(a === current) || y.time - x.time || a.localeCompare(b));
  for (const [, entry] of ordered.slice(rule.limit)) for (const key of entry.keys) storage.removeItem(key);
  // A successfully migrated value no longer needs its duplicate legacy slot.
  for (const [name, entry] of ordered.slice(0, rule.limit)) {
    if (entry.keys.includes(prefix + name)) for (const key of entry.keys) if (key !== prefix + name) storage.removeItem(key);
  }
}

export type PluginStorage = ReturnType<typeof createPluginStorage>;

function browserStorage(): Storage {
  return typeof window === 'undefined' ? globalThis.localStorage : window.localStorage;
}
