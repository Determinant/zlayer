import { commitPublication } from '../publication';
import { isRecord, isSha256, isPirepPayload, isPirepSourceSnapshot, PIREP_MAX_AGE_MS, PIREP_MAX_BYTES, type PirepPayload, type PirepSnapshot } from '@zlayer/contracts';
import { requestJson } from '../../../core/data/request-json';
import { pluginStorage } from '../storage';
import { preparedJson } from '../prepared-file';
import type { PirepLocations } from './locations';
import { decodePirepSource, pirepReceiptEvidence } from './decode';

export type PirepState = { snapshot?: PirepSnapshot; loading: boolean; error?: string; restored?: boolean; resolved?: PirepLocations | undefined };
const files = pluginStorage.files('pireps', {
  maxEntries: 2, maxBytes: 2 * PIREP_MAX_BYTES, maxFileBytes: PIREP_MAX_BYTES, maxUnusedMs: PIREP_MAX_AGE_MS,
});
type SavedPireps = { source: PirepPayload; receiptEvidence: string[] };
const slot = pluginStorage.slot('pireps');
type Pointer = { sha256: string; checkedAt: number };

export class PirepClient {
  private restoring: (Pointer & { result: Promise<SavedPireps> }) | undefined;
  private latest = 0;
  private live = false;
  private receipts: string[] = [];
  private sourceIdentity: string | undefined;
  constructor(readonly url: string) {}
  private artifact(sha256: string, checkedAt: number, signal: AbortSignal) {
    return { url: this.url, identity: sha256, retention: { group: 'pireps' }, label: 'PIREPs', signal,
      validate: async (bytes: ArrayBuffer): Promise<SavedPireps> => {
        const value = await preparedJson(bytes, sha256);
        if (isPirepPayload(value) && value.checkedAt === checkedAt) return { source: value, receiptEvidence: [] };
        if (!isRecord(value) || value.cacheVersion !== 1 || !isPirepPayload(value.source) || value.source.checkedAt !== checkedAt ||
          !isPirepSourceSnapshot({ schemaVersion: 2, checkedAt, source: value.source.source, records: value.receiptEvidence }))
          throw new Error('Invalid saved PIREP identity or receipt evidence');
        return { source: value.source, receiptEvidence: value.receiptEvidence as string[] };
      },
    };
  }
  private saved(): Pointer | SavedPireps | undefined {
    try {
      const saved: unknown = JSON.parse(slot.read() ?? 'null');
      if (!isRecord(saved) || saved.endpoint !== this.url) return;
      if (saved.version === 1 && isSha256(saved.sha256) && typeof saved.checkedAt === 'number' &&
        Number.isSafeInteger(saved.checkedAt) && saved.checkedAt > 0 && saved.checkedAt <= Date.now() + 30_000)
        return { sha256: saved.sha256, checkedAt: saved.checkedAt };
      if (isPirepPayload(saved.snapshot) && saved.snapshot.checkedAt <= Date.now() + 30_000)
        return { source: saved.snapshot, receiptEvidence: [] };
    } catch { /* Optional saved snapshot. */ }
    return undefined;
  }
  private load(pointer: Pointer, signal: AbortSignal) {
    return files.derive({ ...this.artifact(pointer.sha256, pointer.checkedAt, signal), cacheOnly: true,
      create: async () => { throw new Error('PIREPs are not saved'); } });
  }
  async restore(signal: AbortSignal): Promise<PirepState> {
    signal.throwIfAborted();
    const saved = this.saved();
    if (!saved) return { loading: false };
    const pending = 'sha256' in saved ? { ...saved, result: this.load(saved, signal) } : undefined;
    this.restoring = pending;
    try {
      const cached = 'source' in saved ? saved : await pending!.result;
      signal.throwIfAborted();
      if (!this.live && cached.source.checkedAt <= Date.now() + 30_000) {
        const snapshot = decodePirepSource(cached.source, cached.receiptEvidence);
        this.latest = snapshot.checkedAt;
        this.receipts = pirepReceiptEvidence(snapshot);
        this.sourceIdentity = snapshot.source;
        return { snapshot, loading: false, restored: true };
      }
    } catch { signal.throwIfAborted(); /* Optional saved snapshot. */ }
    finally { if (this.restoring === pending) this.restoring = undefined; }
    return { loading: false };
  }
  async refresh(signal: AbortSignal, onReady?: (snapshot: PirepSnapshot) => void) {
    const source = await requestJson(this.url, isPirepPayload, 'PIREPs', { signal, maxBytes: PIREP_MAX_BYTES });
    // A fast current response never waits for disk. A newer pointer must
    // prove its contents before it can veto an older network response.
    const prior = this.saved();
    let savedAt = 0;
    if (prior && 'source' in prior) savedAt = prior.source.checkedAt;
    else if (prior && prior.checkedAt > source.checkedAt && prior.checkedAt !== this.latest) {
      const pending = this.restoring;
      try {
        const cached = await (pending?.sha256 === prior.sha256 && pending.checkedAt === prior.checkedAt
          ? pending.result : this.load(prior, signal));
        savedAt = cached.source.checkedAt;
      } catch { signal.throwIfAborted(); /* Missing or corrupt saved file. */ }
    }
    const now = Date.now();
    if (source.checkedAt > now + 30_000) throw new Error('PIREPs have a future source timestamp');
    // A clock correction can invalidate a previously accepted source timestamp.
    if ([this.latest, savedAt].some(time => time <= now + 30_000 && source.checkedAt < time)) throw new Error('PIREPs returned an older source publication');
    signal.throwIfAborted();
    const sameSource = this.sourceIdentity === source.source && this.latest <= now + 30_000;
    const snapshot = decodePirepSource(source, sameSource ? this.receipts : []);
    const receipts = pirepReceiptEvidence(snapshot);
    this.latest = snapshot.checkedAt; this.live = true; this.receipts = receipts; this.sourceIdentity = source.source;
    onReady?.(snapshot);
    try {
      const members = new Set(source.schemaVersion === 2 ? source.records :
        [...source.reports.map(r => r.sourceXml), ...source.issues.map(i => i.sourceXml)]);
      const receiptEvidence = receipts.filter(xml => !members.has(xml));
      const saved = receiptEvidence.length ? { cacheVersion: 1, source, receiptEvidence } : source;
      const bytes = new TextEncoder().encode(JSON.stringify(saved)).buffer;
      const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(n => n.toString(16).padStart(2, '0')).join('');
      const result = await files.deriveResult({ ...this.artifact(sha256, snapshot.checkedAt, signal), create: async () => bytes });
      signal.throwIfAborted();
      // A slower optional save cannot replace a newer source/receipt witness.
      if (result.saved) await commitPublication(slot.key, signal, save => {
        if (!save || this.receipts !== receipts) return false;
        const current = this.saved();
        if (current && 'sha256' in current && current.checkedAt > snapshot.checkedAt &&
          !(prior && 'sha256' in prior && prior.sha256 === current.sha256 && prior.checkedAt === current.checkedAt)) return false;
        slot.write(JSON.stringify({ version: 1, endpoint: this.url, checkedAt: snapshot.checkedAt, sha256 }));
        return true;
      });
    } catch { signal.throwIfAborted(); /* Storage failure cannot discard live reports. */ }
    return snapshot;
  }
}
