import { gunzipSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { isMetarFeature, isTafReport, matchesReportStation, type ReportKind, type MetarFeature, type TafForecast, type TafReport } from '@zlayer/contracts';
import { orderTafForecasts, metarVisibilityBound, parseVisibility } from '@zlayer/domain';
import { REPORT_DOWNLOAD_LIMIT } from './weather-resources';
import { WeatherSourceError } from './source-error';

export type ReportJob = { kind: ReportKind; compressed: Uint8Array };
const XML_LIMIT = 32 * 1024 * 1024;
type Element = { name: string; attributes: Record<string, string>; text: string; children: Element[] };

function invalid(reason: string): never {
  throw new WeatherSourceError(`Invalid AWC report cache: ${reason}`);
}
function children(node: Element, name: string) {
  return node.children.filter(child => child.name === name);
}
function child(node: Element, name: string) {
  const matches = children(node, name);
  if (matches.length > 1) invalid(`duplicate ${name}`);
  return matches[0];
}
function field(node: Element, name: string): string | undefined {
  const item = child(node, name);
  if (item?.children.length) invalid(name);
  return item?.text.trim() || undefined;
}
function required(node: Element, name: string): string {
  return field(node, name) ?? invalid(name);
}
function coded(node: Element, id: string) {
  const raw = required(node, 'raw_text');
  if (!matchesReportStation(node.name === 'METAR' ? 'metar' : 'taf', raw, id)) invalid(`coded station ${id}`);
  return raw;
}
function numeric(text: string): number {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(Number(text))) invalid('number');
  return Number(text);
}
function optional(node: Element, name: string) {
  const value = field(node, name);
  return value ? numeric(value) : null;
}
function timestamp(node: Element, name: string): number {
  const text = required(node, name);
  const ms = Date.parse(text);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(text) || !Number.isFinite(ms) ||
    new Date(ms).toISOString().slice(0, 19) !== text.slice(0, 19)) invalid(name);
  return ms;
}
function clouds(node: Element, units: number) {
  return children(node, 'sky_condition').map(layer => {
    const { sky_cover: cover, cloud_base_ft_agl: base, cloud_type: type } = layer.attributes;
    if (!cover) invalid('sky cover');
    return { cover, base: base ? numeric(base) / units : null, ...(type ? { type } : {}) };
  });
}
function wind(node: Element) {
  const dir = field(node, 'wind_dir_degrees');
  const degrees = dir && dir !== 'VRB' ? numeric(dir) : null;
  const speed = optional(node, 'wind_speed_kt'), gust = optional(node, 'wind_gust_kt');
  return {
    wdir: dir === 'VRB' ? 'VRB' as const : degrees !== null && degrees >= 0 && degrees <= 360 ? degrees : null,
    wspd: speed !== null && speed >= 0 ? speed : null, wgst: gust !== null && gust >= 0 ? gust : null,
  };
}

// AWC uses both precisions in the same file. Recognize only paired
// sentinels, never arbitrary out-of-bounds coordinates.
function unknownPosition(lat?: number | null, lon?: number | null) {
  return lat === lon && (lat === -99.99 || lat === -99.999);
}
function metar(node: Element, id: string): MetarFeature | undefined {
  const rawOb = coded(node, id), obsTime = new Date(timestamp(node, 'observation_time')).toISOString();
  const lon = numeric(required(node, 'longitude')), lat = numeric(required(node, 'latitude'));
  if (unknownPosition(lat, lon)) return;
  const vertical = optional(node, 'vert_vis_ft');
  const visibility = field(node, 'visibility_statute_mi');
  const bound = visibility && metarVisibilityBound(rawOb, parseVisibility(visibility));
  const result: MetarFeature = {
    type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      id, icaoId: id, rawOb, obsTime,
      fltcat: field(node, 'flight_category') ?? null, visib: bound ?? visibility ?? null,
      // XML is in feet. The METAR GeoJSON consumer expects hundreds of feet, unlike TAF.
      clouds: clouds(node, 100), ceil: vertical === null ? null : vertical / 100, ...wind(node),
      altimInHg: optional(node, 'altim_in_hg'),
      temp: optional(node, 'temp_c'), dewp: optional(node, 'dewpoint_c'), wxString: field(node, 'wx_string'),
      metarType: field(node, 'metar_type'), elev: optional(node, 'elevation_m'),
    },
  };
  if (!isMetarFeature(result)) invalid(`METAR ${id}`);
  return result;
}
function forecast(node: Element): TafForecast {
  return {
    timeFrom: timestamp(node, 'fcst_time_from') / 1000, timeTo: timestamp(node, 'fcst_time_to') / 1000,
    timeBec: field(node, 'time_becoming') ? timestamp(node, 'time_becoming') / 1000 : null,
    fcstChange: field(node, 'change_indicator') ?? null, probability: optional(node, 'probability'),
    visib: field(node, 'visibility_statute_mi') ?? null, vertVis: optional(node, 'vert_vis_ft'),
    clouds: clouds(node, 1), ...wind(node),
  };
}
function taf(node: Element, id: string): TafReport {
  const periods = children(node, 'forecast');
  if (periods.length > 128) invalid('forecast count');
  // AWC can supply the amendment/correction only in its remarks field.
  // Preserve the original bulletin verbatim and keep that marker separate.
  const remarks = field(node, 'remarks');
  const result: TafReport = {
    ...(remarks === 'AMD' || remarks === 'COR' ? { revisionType: remarks } : {}),
    icaoId: id, issueTime: new Date(timestamp(node, 'issue_time')).toISOString(),
    validTimeFrom: timestamp(node, 'valid_time_from') / 1000, validTimeTo: timestamp(node, 'valid_time_to') / 1000,
    lat: optional(node, 'latitude'), lon: optional(node, 'longitude'),
    rawTAF: coded(node, id), fcsts: periods.map(forecast),
  };
  if (unknownPosition(result.lat, result.lon)) result.lat = result.lon = null;
  if (!isTafReport(result)) invalid(`TAF ${id}`);
  result.fcsts = orderTafForecasts(result);
  return result;
}

/** Worker-only. Retain one open record and the per-station wire bytes. No
 * incomplete XML, partial index or ambiguous station reaches the publisher. */
export function readReportCache({ kind, compressed }: ReportJob): Map<string, string> {
  if (compressed.byteLength > REPORT_DOWNLOAD_LIMIT) invalid('compressed size');
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(gunzipSync(compressed, { maxOutputLength: XML_LIMIT }));
  } catch { invalid('gzip or UTF-8'); }
  const index = new Map<string, string>();
  parseReports(kind, xml, (id, text) => index.set(id, text));
  if (!index.size) invalid('empty index');
  return index;
}

/** GeoJSON can return only the latest observation even with hours supplied.
 * Historical XML uses the live units but allows repeated IDs for one station. */
export function readMetarHistory(station: string, body: Uint8Array): string[] {
  const records: string[] = [];
  parseReports('metar', new TextDecoder('utf-8', { fatal: true }).decode(body),
    (_, text) => records.push(text), station);
  return records.reverse(); // AWC returns newest first.
}

function parseReports(kind: ReportKind, xml: string, accept: (id: string, text: string) => void, station?: string) {
  const parser = new SaxesParser({ xmlns: true }), stack: Element[] = [];
  const seen = new Set<string>();
  let records = 0;
  let root: Element | undefined, count = 0, recordNodes = 0, bytes = 0;
  const malformed = () => invalid('XML');
  parser.on('doctype', malformed); parser.on('error', malformed);
  parser.on('opentag', tag => {
    if (tag.uri || ++count > 600_000 || stack.length >= 32 || Object.keys(tag.attributes).length > 32) malformed();
    const item: Element = { name: tag.local, text: '', children: [], attributes: Object.create(null) };
    for (const attr of Object.values(tag.attributes)) if (!attr.uri) item.attributes[attr.local] = attr.value;
    if (!stack.length) {
      if (root || item.name !== 'response') malformed();
      root = item;
    } else if (stack.length === 2 && stack[1]!.name === 'data') {
      if (item.name !== kind.toUpperCase() || records >= (station ? 399 : 15_000)) invalid('record type or count');
      recordNodes = 0;
    } else {
      if (++recordNodes > 4096) invalid('record size');
      stack.at(-1)!.children.push(item);
    }
    stack.push(item);
  });
  function append(text: string) {
    const item = stack.at(-1);
    if (stack.length <= 2 && !text.trim()) return;
    if (!item) return malformed();
    item.text += text;
    if (item.text.length > 16_384) invalid('field size');
  }
  parser.on('text', append); parser.on('cdata', append);
  parser.on('closetag', () => {
    const item = stack.pop()!;
    if (stack.length !== 2 || stack[1]!.name !== 'data') return;
    const id = required(item, 'station_id');
    if (!/^[A-Z0-9]{3,5}$/.test(id) || (station ? id !== station : seen.has(id)) || item.text.trim()) invalid('station');
    records++;
    seen.add(id);
    const report = kind === 'metar' ? metar(item, id) : taf(item, id);
    if (!report) return;
    const value = JSON.stringify(report);
    const size = Buffer.byteLength(value);
    bytes += size;
    if (size > 64 * 1024 || bytes > 16 * 1024 * 1024) invalid('report size');
    accept(id, value);
  });
  parser.write(xml).close();
  if (!root || root.name !== 'response' || root.attributes.version !== '2.0' || root.text.trim() || stack.length) invalid('envelope');
  for (const name of ['warnings', 'errors']) {
    const item = child(root, name);
    if (!item || item.children.length || item.text.trim()) invalid(name);
  }
  if (child(root, 'data_source')?.attributes.name !== kind || child(root, 'request')?.attributes.type !== 'retrieve') invalid('source');
  const data = child(root, 'data');
  if (!data || data.text.trim() || data.attributes.num_results !== String(records)) invalid('incomplete batch');
}
