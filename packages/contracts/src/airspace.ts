import { isRecord, isSha256, isPositiveInteger } from './validation.js';

export const AIRSPACE_MAX_BYTES = 4 * 1024 * 1024;
export const AIRSPACE_MAX_RAW_BYTES = 16 * 1024 * 1024;
export const AIRSPACE_MAX_RECORDS = 10_000;
export const AIRSPACE_MAX_VERTICES = 4_000_000;
export type AirspacePoint = [number, number];
export type AirspaceBounds = [number, number, number, number];
export type AirspaceLimit = { reference: 'MSL' | 'AGL' | 'FL' | 'UNL'; value: number; label: string };
export type AirspaceVolume = {
  id: string; name: string; kind: 'B' | 'C' | 'D' | 'SUA'; type: string; sector: string;
  floor: AirspaceLimit | null; ceiling: AirspaceLimit | null; schedule: string; remarks: string; exclusion: boolean;
  bounds: AirspaceBounds; rings: AirspacePoint[][]; attributes: Record<string, string | number | null>;
};
export type AirspaceSourceIdentity = {
  id: 'Class_Airspace' | 'Special_Use_Airspace'; url: string; updatedAt: number; sha256: string; count: number;
};
export type AirspaceDataset = {
  file: string; bytes: number; sha256: string; source: AirspaceSourceIdentity; bounds: AirspaceBounds;
  format: 'zlayer-airspace'; compression: 'gzip'; uncompressedBytes: number; count: number;
};
export type AirspaceManifest = {
  schemaVersion: 1; type: 'ZLayerAirspaceManifest'; generatedAt: string; checkedAt: string;
  horizontalDatum: 'WGS84'; sources: AirspaceSourceIdentity[]; datasets: AirspaceDataset[];
};
export type AirspaceDocument = { schemaVersion: 1; type: 'ZLayerAirspace'; source: AirspaceSourceIdentity; volumes: AirspaceVolume[] };
const sources = ['Class_Airspace', 'Special_Use_Airspace'] as const;
const text = (v: unknown): v is string => typeof v === 'string' && v.length <= 32_768;
const instant = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v));
const source = (v: unknown): v is AirspaceSourceIdentity => isRecord(v) && sources.includes(v.id as typeof sources[number]) &&
  v.url === `https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/ArcGIS/rest/services/${v.id}/FeatureServer/0` &&
  isPositiveInteger(v.updatedAt) && v.updatedAt < 8.64e15 && isSha256(v.sha256) &&
  isPositiveInteger(v.count) && v.count <= AIRSPACE_MAX_RECORDS;

export function isAirspaceManifest(v: unknown): v is AirspaceManifest {
  if (!isRecord(v) || v.schemaVersion !== 1 || v.type !== 'ZLayerAirspaceManifest' || v.horizontalDatum !== 'WGS84' ||
    !instant(v.generatedAt) || !instant(v.checkedAt) || !Array.isArray(v.sources) || v.sources.length !== sources.length ||
    !v.sources.every((s, i) => source(s) && s.id === sources[i] && s.updatedAt <= Date.parse(String(v.checkedAt))) ||
    !Array.isArray(v.datasets) || !v.datasets.length || v.datasets.length > 512) return false;
  const identities = v.sources as AirspaceSourceIdentity[], files = new Set<string>(), counts = new Map<string, number>();
  return v.datasets.every(d => {
    if (!isRecord(d) || !source(d.source) || !identities.some(s => sameSource(s, d.source)) || !bounds(d.bounds) ||
      d.format !== 'zlayer-airspace' || d.compression !== 'gzip' || !isSha256(d.sha256) || typeof d.file !== 'string' ||
      !/^airspace-(class|sua)-\d+-\d+(?:-[01])*\.json\.[a-f0-9]{64}\.gz$/.test(d.file) ||
      !d.file.startsWith(`airspace-${d.source.id === 'Class_Airspace' ? 'class' : 'sua'}-`) ||
      !d.file.endsWith(`.${d.sha256}.gz`) || files.has(d.file) || !isPositiveInteger(d.bytes) || d.bytes > AIRSPACE_MAX_BYTES ||
      !isPositiveInteger(d.uncompressedBytes) || d.uncompressedBytes > AIRSPACE_MAX_RAW_BYTES ||
      !isPositiveInteger(d.count) || d.count > 128) return false;
    files.add(d.file); counts.set(d.source.id, (counts.get(d.source.id) ?? 0) + d.count);
    return true;
  }) && identities.every(s => counts.get(s.id) === s.count);
}

const sameSource = (a: AirspaceSourceIdentity, b: unknown) => source(b) &&
  a.id === b.id && a.url === b.url && a.updatedAt === b.updatedAt && a.sha256 === b.sha256 && a.count === b.count;

function limit(v: unknown): v is AirspaceLimit | null {
  return v === null || isRecord(v) && text(v.label) && !!v.label && typeof v.value === 'number' && Number.isFinite(v.value) &&
    (v.reference === 'MSL' && v.value >= -1500 && v.value <= 100000 ||
      v.reference === 'AGL' && v.value >= 0 && v.value <= 100000 ||
      v.reference === 'FL' && v.value >= 0 && v.value <= 1000 || v.reference === 'UNL' && v.value === 0);
}
const point = (v: unknown): v is AirspacePoint => Array.isArray(v) && v.length === 2 &&
  v.every(n => typeof n === 'number' && Number.isFinite(n)) && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90;
const bounds = (v: unknown): v is AirspaceBounds => Array.isArray(v) && v.length === 4 &&
  point(v.slice(0, 2)) && point(v.slice(2)) && v[0] <= v[2] && v[1] <= v[3];

/** Authenticate wire bytes separately, then check structure, source ownership and allocation. */
export function isAirspaceDocument(v: unknown, expected: AirspaceDataset): v is AirspaceDocument {
  if (!isRecord(v) || v.schemaVersion !== 1 || v.type !== 'ZLayerAirspace' || !source(v.source) ||
    !sameSource(expected.source, v.source) ||
    !Array.isArray(v.volumes) || v.volumes.length !== expected.count) return false;
  let vertices = 0;
  const ids = new Set<string>();
  return v.volumes.every(volume => {
    if (!isRecord(volume) || !text(volume.id) || !volume.id.startsWith(`${expected.source.id}:`) || ids.has(volume.id) ||
      !text(volume.name) || !volume.name || !text(volume.type) || !volume.type || !text(volume.sector) ||
      !text(volume.schedule) || !text(volume.remarks) || typeof volume.exclusion !== 'boolean' ||
      !(expected.source.id === 'Class_Airspace' ? ['B', 'C', 'D'].includes(String(volume.kind)) : volume.kind === 'SUA') ||
      !limit(volume.floor) || !limit(volume.ceiling) || !isRecord(volume.attributes) ||
      !Object.values(volume.attributes).every(p => p === null || text(p) || typeof p === 'number' && Number.isFinite(p)) ||
      !bounds(volume.bounds) || volume.bounds[0] < expected.bounds[0] || volume.bounds[1] < expected.bounds[1] ||
      volume.bounds[2] > expected.bounds[2] || volume.bounds[3] > expected.bounds[3] ||
      !Array.isArray(volume.rings) || !volume.rings.length) return false;
    const box = volume.bounds;
    ids.add(volume.id);
    return volume.rings.every(ring => {
      if (!Array.isArray(ring) || ring.length < 4 || (vertices += ring.length) > AIRSPACE_MAX_VERTICES) return false;
      return ring.every(p => point(p) && p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3]) &&
        ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1];
    });
  });
}
