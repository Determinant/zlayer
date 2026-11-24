import { GLOBAL_PRESSURE_LEADS, GLOBAL_PRESSURE_PROCESSING, type GlobalPressureCatalog, type GlobalPressureArtifact } from '@zlayer/contracts';
import { digest } from '../../tools/info-server/upstream';
import { pressureSourceUrl } from '../../tools/info-server/pressure-source';

export function pressureFixture(now: number) {
  const runTime = Math.floor(now / (6 * 3600_000)) * 6 * 3600_000;
  const files = new Map<string, Buffer>();
  const catalog: GlobalPressureCatalog = { schemaVersion: 1, model: 'gfs', processing: GLOBAL_PRESSURE_PROCESSING,
    runTime, checkedAt: now, frames: GLOBAL_PRESSURE_LEADS.map(leadHours => {
      const validTime = runTime + leadHours * 3600_000;
      const value: GlobalPressureArtifact = { schemaVersion: 1, model: 'gfs', processing: GLOBAL_PRESSURE_PROCESSING,
        runTime, validTime, leadHours, source: { url: pressureSourceUrl(runTime, leadHours), sha256: 'a'.repeat(64),
          range: 'bytes=0-99', byteLength: 1000, etag: '"fixture"' },
        lines: [-20, 0, 20].map((latitude, i) => ({ id: `${1012 + i * 4}:0`, pressureHpa: 1012 + i * 4,
          coordinates: [-180, -90, 0, 90, 180].map(longitude => [longitude, latitude]) })) };
      const bytes = Buffer.from(JSON.stringify(value)), sha256 = digest(bytes), path = `${sha256}.json`;
      files.set(path, bytes);
      return { validTime, leadHours, sha256, sourceHash: value.source.sha256, path, byteLength: bytes.length };
    }) };
  return { catalog, files };
}
