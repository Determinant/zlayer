import { isRecord } from '@zlayer/contracts';
import { optionalStorage } from '../../core/storage/optional-storage';
import { pluginStorage } from './storage';

type Publication = { checkedAt: number; runTime?: number };

/** A corrected device clock may invalidate a previously accepted source time. */
export function olderPublication(next: Publication, previous: Publication | undefined, now: number) {
  return previous !== undefined && previous.checkedAt <= now + 60_000 &&
    (next.checkedAt < previous.checkedAt ||
      next.runTime !== undefined && previous.runTime !== undefined && next.runTime < previous.runTime);
}

/** Serialize pointer comparison and replacement across windows. A broken
 * storage lock must still allow live delivery without a late write. */
export async function commitPublication(key: string, signal: AbortSignal, commit: (save: boolean) => boolean) {
  signal.throwIfAborted();
  const locks = globalThis.navigator?.locks;
  if (!locks) return commit(true);
  try {
    return await optionalStorage(s => locks.request(key, { signal: s }, () => {
      s.throwIfAborted();
      return commit(true);
    }), signal);
  } catch {
    signal.throwIfAborted();
    return commit(false);
  }
}

/** Small catalogs and advisory snapshots share the same inline storage format. */
export class InlinePublication<T extends Publication> {
  private readonly slot;
  private latest?: Publication;

  constructor(name: string, private readonly endpoint: string,
    private readonly valid: (value: unknown) => value is T,
    private readonly compatible?: (endpoint: string) => boolean) {
    this.slot = pluginStorage.slot(name);
  }

  private read(now: number): T | undefined {
    try {
      const saved: unknown = JSON.parse(this.slot.read() ?? 'null');
      if (isRecord(saved) && typeof saved.endpoint === 'string' &&
        (saved.endpoint === this.endpoint || this.compatible?.(saved.endpoint)) &&
        this.valid(saved.snapshot) && saved.snapshot.checkedAt <= now + 60_000) return saved.snapshot;
    } catch { /* Optional storage. */ }
    return undefined;
  }

  restore(): T | undefined {
    const now = Date.now(), snapshot = this.read(now);
    if (!snapshot || olderPublication(snapshot, this.latest, now)) return undefined;
    this.latest = { checkedAt: snapshot.checkedAt, ...(snapshot.runTime === undefined ? {} : { runTime: snapshot.runTime }) };
    return snapshot;
  }

  async accept(snapshot: T, signal: AbortSignal, now = Date.now()): Promise<T> {
    const accepted = await commitPublication(this.slot.key, signal, save => {
      if (olderPublication(snapshot, this.latest, now) || olderPublication(snapshot, this.read(now), now)) return false;
      this.latest = { checkedAt: snapshot.checkedAt, ...(snapshot.runTime === undefined ? {} : { runTime: snapshot.runTime }) };
      if (save) {
        try { this.slot.write(JSON.stringify({ endpoint: this.endpoint, snapshot })); }
        catch { /* Live data remains usable without persistence. */ }
      }
      return true;
    });
    signal.throwIfAborted();
    if (!accepted) throw new Error('Weather feed returned an older source publication');
    return snapshot;
  }
}
