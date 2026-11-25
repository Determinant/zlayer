import { isRecord, isSha256 } from './validation.js';

export const GLOBAL_PRESSURE_MAX_BYTES = 8 * 1024 * 1024;
export const GLOBAL_PRESSURE_MAX_POSITIONS = 200_000;
export const GLOBAL_PRESSURE_MAX_LINES = 5000;
export const GLOBAL_PRESSURE_MAX_LINE_POSITIONS = 10000;
export const GLOBAL_PRESSURE_CATALOG_MAX_BYTES = 64 * 1024;
export const GLOBAL_PRESSURE_PROCESSING = 'gfs-prmsl-isolines-v1';
export const GLOBAL_PRESSURE_LEADS = Array.from({ length: 25 }, (_, i) => i * 3);
export type PressurePosition = [number, number];
export type PressureLine = { id: string; pressureHpa: number; coordinates: PressurePosition[] };
export type GlobalPressureArtifact = {
  schemaVersion: 1; processing: typeof GLOBAL_PRESSURE_PROCESSING; model: 'gfs';
  runTime: number; validTime: number; leadHours: number;
  source: { url: string; sha256: string; range: string; etag: string; byteLength: number };
  lines: PressureLine[];
};
export type GlobalPressureFile = {
  validTime: number; leadHours: number; path: string; sha256: string; sourceHash: string; byteLength: number;
};
export type GlobalPressureCatalog = {
  schemaVersion: 1; model: 'gfs'; processing: typeof GLOBAL_PRESSURE_PROCESSING;
  runTime: number; checkedAt: number; frames: GlobalPressureFile[];
};
const hour = 3600_000;
const instant = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 8.64e15;
const run = (value: unknown): value is number => instant(value) && value % (6 * hour) === 0;
const lead = (value: unknown): value is number => typeof value === 'number' && GLOBAL_PRESSURE_LEADS.includes(value);
export function isGlobalPressureCatalog(value: unknown): value is GlobalPressureCatalog {
  if (!isRecord(value) || value.schemaVersion !== 1 || value.model !== 'gfs' || value.processing !== GLOBAL_PRESSURE_PROCESSING ||
    !run(value.runTime) || !instant(value.checkedAt) || value.checkedAt < value.runTime ||
    !Array.isArray(value.frames) || value.frames.length !== GLOBAL_PRESSURE_LEADS.length) return false;
  const runTime = value.runTime;
  return value.frames.every((f, i) => isRecord(f) && f.leadHours === GLOBAL_PRESSURE_LEADS[i] &&
    f.validTime === runTime + GLOBAL_PRESSURE_LEADS[i]! * hour && isSha256(f.sha256) && isSha256(f.sourceHash) && f.path === `${f.sha256}.json` &&
    typeof f.byteLength === 'number' && Number.isSafeInteger(f.byteLength) && f.byteLength > 0 && f.byteLength <= GLOBAL_PRESSURE_MAX_BYTES);
}
export function isGlobalPressureArtifact(value: unknown): value is GlobalPressureArtifact {
  if (!isRecord(value) || value.schemaVersion !== 1 || value.processing !== GLOBAL_PRESSURE_PROCESSING || value.model !== 'gfs' ||
    !run(value.runTime) || !lead(value.leadHours) || value.validTime !== value.runTime + value.leadHours * hour ||
    !isRecord(value.source) || typeof value.source.url !== 'string' || value.source.url.length > 2048 ||
    !value.source.url.startsWith('https://') || !isSha256(value.source.sha256) ||
    typeof value.source.etag !== 'string' || !/^"[^"\r\n]{1,128}"$/.test(value.source.etag) ||
    typeof value.source.range !== 'string' || !/^bytes=\d+-\d+$/.test(value.source.range) ||
    typeof value.source.byteLength !== 'number' || !Number.isSafeInteger(value.source.byteLength) || value.source.byteLength <= 0 ||
    !Array.isArray(value.lines) || value.lines.length > GLOBAL_PRESSURE_MAX_LINES) return false;
  const [start, end] = value.source.range.slice(6).split('-').map(Number);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start! > end! || end! >= value.source.byteLength || end! - start! + 1 > GLOBAL_PRESSURE_MAX_BYTES) return false;
  let positions = 0;
  const ids = new Set<string>();
  return value.lines.every(line => {
    if (!isRecord(line) || typeof line.id !== 'string' || !line.id || line.id.length > 80 || ids.has(line.id) ||
      typeof line.pressureHpa !== 'number' || !Number.isInteger(line.pressureHpa) || line.pressureHpa % 4 !== 0 ||
      line.pressureHpa < 500 || line.pressureHpa > 1200 || !Array.isArray(line.coordinates) || line.coordinates.length < 2 ||
      line.coordinates.length > GLOBAL_PRESSURE_MAX_LINE_POSITIONS || (positions += line.coordinates.length) > GLOBAL_PRESSURE_MAX_POSITIONS) return false;
    ids.add(line.id);
    let previous: number | undefined;
    return line.coordinates.every(p => {
      if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== 'number' || !Number.isFinite(p[0]) || Math.abs(p[0]) > 180 ||
        typeof p[1] !== 'number' || !Number.isFinite(p[1]) || Math.abs(p[1]) > 90 || previous !== undefined && Math.abs(p[0] - previous) > 180) return false;
      previous = p[0]; return true;
    });
  });
}
