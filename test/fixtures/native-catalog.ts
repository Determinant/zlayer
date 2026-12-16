import { AWC_GRID_FIELDS, type AwcGridProduct } from '@zlayer/contracts';
import { OUTPUT_GRID, SOURCE_ROOT, WIND_PRESSURES, SURFACE_WIND_FIELDS, modelPath, type NativeManifest, type SourceRecord } from '../../src/layers/weather-awc/grids/native-source';
import { WEATHER_NOW } from './awc-advisories';
import { encodeNativeCatalog, decodeNativeCatalog } from '../../src/layers/weather-awc/grids/native-catalog';

/** Complete catalog metadata at production horizons, with pinned synthetic ranges. */
export function nativeCatalogFixture(product: AwcGridProduct): NativeManifest {
  const runTime = WEATHER_NOW - 3600000, frames: NativeManifest['frames'] = [];
  const record = (path: string, index: number): SourceRecord => ({ path, start: 1000000 + index * 1000000,
    end: 1999999 + index * 1000000, indexHash: 'a'.repeat(64),
    version: { byteLength: 400000000, etag: `"${'b'.repeat(64)}"` } });
  const terrainPath = modelPath('clouds', runTime, 0), terrain = record(terrainPath, 0);
  for (let lead = product === 'icing' ? 1 : 0; lead <= 18; lead++) {
    const path = modelPath(product, runTime, lead);
    const levels = product === 'winds' ? [0, ...WIND_PRESSURES] : product === 'icing' ? Array.from({ length: 60 }, (_, i) => (i + 1) * 500) : [0];
    for (const level of levels) {
      const surface = product === 'winds' && level === 0;
      const fields = surface ? SURFACE_WIND_FIELDS : AWC_GRID_FIELDS[product];
      frames.push({ validTime: runTime + lead * 3600000, altitudeFtMsl: product === 'icing' ? level : null,
        ...(product === 'winds' ? surface ? { heightAglM: 10 as const } : { pressureHpa: level } : {}),
        records: { ...(product === 'clouds' ? {} : { terrain }), ...Object.fromEntries(fields.map((field, i) => [field, record(path, i + 1)])) },
        sources: [SOURCE_ROOT + path, ...(product === 'clouds' ? [] : [SOURCE_ROOT + terrainPath])] });
    }
  }
  return decodeNativeCatalog(encodeNativeCatalog({ schemaVersion: 1, encoding: 'grib2', product, model: product === 'icing' ? 'IFI' : 'HRRR',
    generation: `${product}-${runTime}`, runTime, checkedAt: WEATHER_NOW, publishedAt: WEATHER_NOW,
    cadenceMs: 3600000, grid: OUTPUT_GRID, fields: AWC_GRID_FIELDS[product], frames, ...(product === 'winds' ? { windBlocks: 1 } : {}) }));
}
