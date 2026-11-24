import { isRecord, isGlobalPressureCatalog, isGlobalPressureArtifact, GLOBAL_PRESSURE_CATALOG_MAX_BYTES,
  GLOBAL_PRESSURE_MAX_BYTES, type GlobalPressureCatalog, type GlobalPressureArtifact, type GlobalPressureFile } from '@zlayer/contracts';
import { requestJson } from '../../../core/data/request-json';
import { pluginStorage } from '../storage';
import { preparedJson } from '../prepared-file';

export type GlobalPressureState = { snapshot?: GlobalPressureCatalog; loading: boolean; error?: string; restored?: boolean };
const files = pluginStorage.files('global-pressure', { maxEntries: 8, maxBytes: 32 * 1024 * 1024,
  maxFileBytes: GLOBAL_PRESSURE_MAX_BYTES, maxUnusedMs: 48 * 3600_000 });

/** Discovery is small; acquire only the selected frame, retaining visited files
 * in the shared optional cache and at most one decoded frame in memory. */
export class GlobalPressureClient {
  private known: { hash: string; byteLength: number; value: GlobalPressureArtifact } | undefined;
  constructor(readonly baseUrl: string) {}
  release() { this.known = undefined; }
  restore(): GlobalPressureState {
    try {
      const saved: unknown = JSON.parse(pluginStorage.slot('global-pressure').read() ?? 'null');
      if (isRecord(saved) && saved.endpoint === this.baseUrl && isGlobalPressureCatalog(saved.snapshot) && saved.snapshot.checkedAt <= Date.now() + 60_000)
        return { snapshot: saved.snapshot, loading: false, restored: true };
    } catch { /* Optional metadata; selected files are authenticated on load. */ }
    return { loading: false };
  }
  async refresh(signal: AbortSignal): Promise<GlobalPressureCatalog> {
    const snapshot = await requestJson(new URL('global-pressure.json', this.baseUrl).href, isGlobalPressureCatalog,
      'GFS global pressure', { signal, maxBytes: GLOBAL_PRESSURE_CATALOG_MAX_BYTES });
    signal.throwIfAborted();
    if (snapshot.checkedAt > Date.now() + 60_000) throw new Error('Future GFS source check');
    if (!snapshot.frames.some(frame => frame.sha256 === this.known?.hash)) this.release();
    try { pluginStorage.slot('global-pressure').write(JSON.stringify({ endpoint: this.baseUrl, snapshot })); }
    catch { /* A saved catalog does not promise offline frame availability. */ }
    return snapshot;
  }
  async load(file: GlobalPressureFile, signal: AbortSignal, onReady?: (value: GlobalPressureArtifact) => void): Promise<GlobalPressureArtifact> {
    signal.throwIfAborted();
    const matches = (value: GlobalPressureArtifact) => value.validTime === file.validTime && value.leadHours === file.leadHours && value.source.sha256 === file.sourceHash;
    if (this.known?.hash === file.sha256) {
      if (!matches(this.known.value) || this.known.byteLength !== file.byteLength) throw new Error('GFS pressure artifact identity mismatch');
      onReady?.(this.known.value); return this.known.value;
    }
    const value = await files.load<GlobalPressureArtifact>({ url: new URL(`global-pressure/${file.path}`, this.baseUrl).href,
      identity: file.sha256, byteLength: file.byteLength, retention: { group: 'global-pressure' },
      signal, label: 'GFS global pressure', cacheOnly: !navigator.onLine,
      onReady: value => { if (!signal.aborted) onReady?.(value); },
      validate: async bytes => {
        const value = await preparedJson(bytes, file.sha256);
        if (!isGlobalPressureArtifact(value) || !matches(value))
          throw new Error('GFS pressure artifact identity mismatch');
        return value;
      } });
    signal.throwIfAborted();
    this.known = { hash: file.sha256, byteLength: file.byteLength, value }; return value;
  }
}
