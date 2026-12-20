import { InlinePublication } from '../publication';
import { isRadarCatalog, isRadarContours, RADAR_MAX_BYTES, type RadarCatalog, type RadarFile, type RadarContours } from '@zlayer/contracts';
import { requestJson } from '../../../core/data/request-json';
import { pluginStorage } from '../storage';
import { preparedJson } from '../prepared-file';
import { createTaskLimiter } from '../../../core/data/task-limiter';

export type RadarState = { snapshot?: RadarCatalog; loading: boolean; error?: string };
const files = pluginStorage.files('radar', { maxEntries: 24, maxBytes: 64 * 1024 * 1024, maxFileBytes: RADAR_MAX_BYTES, maxUnusedMs: 3600_000 });
const readContours = createTaskLimiter(2);
export class RadarClient {
  private readonly publication;
  constructor(readonly baseUrl: string) {
    this.publication = new InlinePublication('radar', baseUrl, isRadarCatalog);
  }
  restore(): RadarState {
    const snapshot = this.publication.restore();
    return snapshot ? { snapshot, loading: false } : { loading: false };
  }
  async refresh(signal: AbortSignal): Promise<RadarCatalog> {
    const snapshot = await requestJson(new URL('latest.json', this.baseUrl).href, isRadarCatalog, 'NOAA radar', { signal, maxBytes: 1024 * 1024 });
    if (snapshot.checkedAt > Date.now() + 60_000) throw new Error('Future radar source check');
    signal.throwIfAborted();
    return this.publication.accept(snapshot, signal);
  }
  async load(file: RadarFile, signal: AbortSignal, onReady?: (value: RadarContours) => void): Promise<RadarContours> {
    return files.load({ url: new URL(file.path, this.baseUrl).href, identity: file.sha256, byteLength: file.byteLength,
      retention: { group: 'radar' },
      signal, label: 'Radar contours', cacheOnly: !navigator.onLine, run: readContours, ...(onReady ? { onReady } : {}),
      validate: async bytes => {
        const value = await preparedJson(bytes, file.sha256);
        if (!isRadarContours(value) || value.site !== file.site || value.observedAt !== file.observedAt || value.source !== file.source || value.sourceHash !== file.sourceHash ||
          JSON.stringify(value.bounds) !== JSON.stringify(file.bounds)) throw new Error('Radar scan identity mismatch');
        return value;
      },
    });
  }
}
