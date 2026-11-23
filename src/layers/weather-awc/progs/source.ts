import { isRecord, type SurfaceBoundary, type SurfaceFeature, type SurfaceFrame, type SurfacePhase } from '@zlayer/contracts';
import { surfaceLineCurve } from './curves';
import { wrapLongitude, dateLineCrossing, type GeographicPosition } from '../geographic';

export class SurfaceSourceError extends Error {}
function sourceDocument(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new SurfaceSourceError('Invalid NOAA chart JSON'); }
}

export const SURFACE_CATALOG = 'https://aviationweather.gov/api/data/progchart';
const HOUR = 3600_000;
export type SurfaceChart = { file: string; referenceTime: number; validTime: number; forecastHour: number; source: string };
/** AWC publishes short/medium-range products on independent schedules. Coverage
 * can contract without a rollback; compare the leading stop and shared cycles,
 * never use the farthest forecast as a catalog revision. */
export function isOlderSurfaceCatalog(next: readonly Pick<SurfaceChart, 'validTime' | 'referenceTime'>[],
  previous: readonly Pick<SurfaceChart, 'validTime' | 'referenceTime'>[]): boolean {
  return !!previous.length && (next[0]!.validTime < previous[0]!.validTime ||
    next.some(frame => previous.some(old => old.validTime === frame.validTime && old.referenceTime > frame.referenceTime)));
}
function referenceTime(text: string): number {
  if (!/^\d{8}_\d{2}$/.test(text)) throw new SurfaceSourceError('Invalid NOAA chart cycle');
  const iso = `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T${text.slice(9)}:00:00.000Z`;
  const time = Date.parse(iso);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== iso) throw new SurfaceSourceError('Invalid NOAA chart date');
  return time;
}
/** Only catalog-listed WPC files on the fixed AWC host can be acquired. */
export function parseSurfaceCatalog(text: string, checkedAt: number): SurfaceChart[] {
  if (text.length > 16 * 1024) throw new SurfaceSourceError('Surface catalog exceeds its size limit');
  const value = sourceDocument(text);
  if (!isRecord(value) || !Array.isArray(value.prog) || !value.prog.length || value.prog.length > 32) throw new SurfaceSourceError('Invalid surface catalog');
  const charts = value.prog.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.file !== 'string') throw new SurfaceSourceError('Invalid surface catalog entry');
    const match = /^(\d{8}_\d{2})_F(\d{3})_wpc\.geojson$/.exec(entry.file);
    if (!match) throw new SurfaceSourceError('Invalid NOAA chart filename');
    const reference = referenceTime(match[1]!), hour = Number(match[2]);
    if (entry.fhr !== hour || hour > 168 || reference > checkedAt + 60_000 || entry.vsecs !== (reference + hour * HOUR) / 1000) {
      throw new SurfaceSourceError('NOAA chart filename and valid time disagree');
    }
    return { file: entry.file, referenceTime: reference, validTime: reference + hour * HOUR, forecastHour: hour,
      source: `https://aviationweather.gov/data/products/wpc/${entry.file.slice(0, 8)}/${entry.file}` };
  }).sort((a, b) => a.validTime - b.validTime);
  if (charts.filter(c => c.forecastHour === 0).length > 1 || new Set(charts.map(c => c.validTime)).size !== charts.length ||
    new Set(charts.map(c => c.file)).size !== charts.length) throw new SurfaceSourceError('Duplicate surface catalog entries');
  return charts;
}
function position(value: unknown, context: string): GeographicPosition {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(v => typeof v === 'number' && Number.isFinite(v)) ||
    Math.abs(value[0]) > 360 || Math.abs(value[1]) > 90) throw new SurfaceSourceError(`Invalid NOAA chart coordinate (${context})`);
  // AWC also publishes unwrapped degrees west (e.g. −290° = 70° E).
  const longitude = value[0] as number;
  return [wrapLongitude(longitude), value[1] as number];
}
function lineGeometry(coordinates: GeographicPosition[]): Extract<SurfaceFeature, { kind: 'ISOBAR' }>['geometry'] {
  // Partition after smoothing so length boundaries retain the original spline
  // tangents. Each length split shares a point; date-line splits share latitude.
  const lines: GeographicPosition[][] = [[coordinates[0]!]];
  for (let i = 1; i < coordinates.length; i++) {
    const a = coordinates[i - 1]!, b = coordinates[i]!;
    const crossing = dateLineCrossing(a, b);
    if (crossing) {
      if (lines.at(-1)!.length === 5000) lines.push([a]);
      lines[lines.length - 1]!.push(crossing.leaving); lines.push([crossing.entering]);
    }
    if (lines.at(-1)!.length === 5000) lines.push([lines.at(-1)!.at(-1)!]);
    lines[lines.length - 1]!.push(b);
  }
  return lines.length === 1 ? { type: 'LineString', coordinates } : { type: 'MultiLineString', coordinates: lines };
}
function appendLine(features: SurfaceFeature[], feature: Extract<SurfaceFeature, { kind: 'ISOBAR' | SurfaceBoundary }>) {
  const geometry = feature.geometry;
  if (geometry.type !== 'MultiLineString' || geometry.coordinates.length <= 20) { features.push(feature); return; }
  // Global isobars can cross the date line more than twenty times. Preserve
  // every segment in bounded features accepted by existing clients.
  for (let start = 0; start < geometry.coordinates.length; start += 20) {
    features.push({ ...feature, id: `${feature.id}:${start / 20}`,
      geometry: { type: 'MultiLineString', coordinates: geometry.coordinates.slice(start, start + 20) } });
  }
}
const FRONT_CODES: Record<number, SurfaceBoundary> = {
  20: 'STNRY', 25: 'STNRY', 28: 'STNRY', 220: 'WARM', 225: 'WARM', 228: 'WARM',
  420: 'COLD', 425: 'COLD', 428: 'COLD', 620: 'OCFNT', 625: 'OCFNT', 628: 'OCFNT',
  720: 'DRYLINE', 840: 'TROF', 920: 'SQUALL', 940: 'SQUALL',
};
const CENTERS = { high: 'HIGH', low: 'LOW', 'tropical storm': 'TROPICAL_STORM', hurricane: 'HURRICANE' } as const;
/** Preserve every source record; unrecognized weather symbols reject a replacement.
 * Empty text annotations have no visible feature; the source document retains them.
 * Pressure labels are independent source points, not guessed center/isobar values. */
export function parseSurfaceChart(text: string, chart: SurfaceChart, checkedAt: number, sourceHash: string): SurfaceFrame {
  if (text.length > 512 * 1024) throw new SurfaceSourceError('NOAA chart exceeds its size limit');
  const value = sourceDocument(text);
  if (!isRecord(value) || value.type !== 'FeatureCollection' || !Array.isArray(value.features) ||
    value.features.length < 2 || value.features.length > 2501 || value.exceededTransferLimit) throw new SurfaceSourceError('Invalid NOAA chart collection');
  let metadata = false;
  const features: SurfaceFeature[] = [];
  for (const [index, record] of value.features.entries()) {
    const context = `${chart.file}, feature ${index}`;
    const sourceError = (message: string) => new SurfaceSourceError(`${message} (${context})`);
    if (!isRecord(record) || record.type !== 'Feature' || !isRecord(record.properties)) throw sourceError('Invalid NOAA chart feature');
    const p = record.properties;
    if (p.type === 'fronts') {
      if (metadata || p.datim !== chart.file.slice(0, 11) || p.fhr !== chart.forecastHour || record.geometry != null) throw sourceError('NOAA chart metadata does not match its catalog');
      metadata = true; continue;
    }
    if (Object.keys(p).length > 24 || !Object.values(p).every(value => typeof value === 'string' && value.length <= 1024 ||
      typeof value === 'number' && Number.isFinite(value))) throw sourceError('Unsupported NOAA chart properties');
    if (!isRecord(record.geometry)) throw sourceError('Missing NOAA chart geometry');
    const common = { id: `${sourceHash}:${index}`, sourceProperties: { ...p } as Record<string, string | number> };
    const g = record.geometry;
    if (p.type === 1 || p.type === 2) {
      if (g.type !== 'LineString' || !Array.isArray(g.coordinates) || g.coordinates.length < 1 || g.coordinates.length > 5000) {
        throw sourceError('Invalid NOAA chart line');
      }
      const controls = g.coordinates.map(value => position(value, context));
      // NOAA occasionally supplies a one-point boundary. Retain its location as
      // a zero-length line, plus the unchanged source record; never invent extent.
      const coordinates = controls.length === 1 ? [controls[0]!, controls[0]!] : surfaceLineCurve(controls);
      if (p.type === 1) appendLine(features, { ...common, kind: 'ISOBAR', geometry: lineGeometry(coordinates) });
      else {
        const kind = typeof p.fcode === 'number' ? FRONT_CODES[p.fcode] : undefined;
        if (!kind || ![1, 2].includes(p.fpipdr as number) || typeof p.front !== 'string') throw sourceError(`Unsupported NOAA front: ${p.fcode}`);
        if (p.fpipdr === 2) coordinates.reverse();
        const phase: SurfacePhase = Number(p.fcode) % 10 === 5 ? 'forming' : Number(p.fcode) % 10 === 8 ? 'weakening' : 'normal';
        appendLine(features, { ...common, kind, phase, geometry: lineGeometry(coordinates) });
      }
    } else if (p.type === 15 || p.type === 21) {
      if (g.type !== 'Point') throw sourceError('Invalid NOAA chart point');
      const geometry = { type: 'Point' as const, coordinates: position(g.coordinates, context) };
      if (p.type === 21 && typeof p.text === 'string') {
        const label = p.text.replace(/\$/g, '\n').trim();
        if (!label) continue;
        features.push({ ...common, kind: 'LABEL', text: label, geometry });
      } else if (p.type === 15 && typeof p.code === 'string' && Object.hasOwn(CENTERS, p.code)) {
        features.push({ ...common, kind: CENTERS[p.code as keyof typeof CENTERS], geometry });
      } else if (p.type === 15 && p.code === 'unk') {
        // NOAA explicitly supplies this unclassified symbol. Keep its location
        // visible and its properties inspectable without guessing weather meaning.
        features.push({ ...common, kind: 'LABEL', text: '?', geometry });
      } else throw sourceError(`Unsupported NOAA point: ${p.code ?? p.text}`);
    } else throw sourceError(`Unsupported NOAA chart feature: ${p.type}`);
  }
  if (!metadata || !features.some(f => f.kind === 'ISOBAR')) throw new SurfaceSourceError('Incomplete NOAA pressure chart');
  return { validTime: chart.validTime, referenceTime: chart.referenceTime, checkedAt, source: chart.source, sourceHash, sourceDocument: text, features };
}
