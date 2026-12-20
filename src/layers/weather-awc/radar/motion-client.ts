import { InlinePublication } from '../publication';
import { isRadarMotionCatalog, isRadarMotionSnapshot, RADAR_MOTION_MAX_BYTES,
  type RadarMotionCatalog, type RadarMotionFile, type RadarMotionSnapshot } from '@zlayer/contracts';
import { requestJson } from '../../../core/data/request-json';
import { pluginStorage } from '../storage';
import { preparedJson } from '../prepared-file';

export type RadarMotionState = { snapshot?: RadarMotionCatalog; loading: boolean; error?: string };
const files = pluginStorage.files('radar-motion', { maxEntries: 24, maxBytes: 16 * 1024 * 1024, maxFileBytes: RADAR_MOTION_MAX_BYTES, maxUnusedMs: 3600_000 });
export class RadarMotionClient {
  private readonly publication;
  constructor(readonly baseUrl: string) {
    this.publication = new InlinePublication('radar-motion', baseUrl, isRadarMotionCatalog);
  }
  restore(): RadarMotionState {
    const snapshot = this.publication.restore();
    return snapshot ? { snapshot, loading: false } : { loading: false };
  }
  async refresh(signal: AbortSignal): Promise<RadarMotionCatalog> {
    const snapshot = await requestJson(new URL('motion/latest.json', this.baseUrl).href, isRadarMotionCatalog, 'NOAA storm motion', { signal, maxBytes: 32 * 1024 });
    if (snapshot.checkedAt > Date.now() + 60_000) throw new Error('Future storm motion source check');
    signal.throwIfAborted();
    return this.publication.accept(snapshot, signal);
  }
  load(file: RadarMotionFile, signal: AbortSignal, onReady?: (value: RadarMotionSnapshot) => void): Promise<RadarMotionSnapshot> {
    return files.load({ url: new URL(file.path, this.baseUrl).href, identity: file.sha256, byteLength: file.byteLength,
      retention: { group: 'radar-motion' },
      signal, label: 'Storm motion', cacheOnly: !navigator.onLine, ...(onReady ? { onReady } : {}),
      validate: async bytes => {
        const value = await preparedJson(bytes, file.sha256);
        if (!isRadarMotionSnapshot(value) || value.scans.some(s => s.observedAt > file.availableAt + 60_000)) throw new Error('Storm motion identity mismatch');
        return value;
      },
    });
  }
}
