import type { TfrArea, TfrIndexEntry } from '@zlayer/contracts';
import { polygon } from '../../../src/layers/notams/area-geometry';
import { NOTAM_COORDINATE, notamCoordinate, type NotamCoordinate } from '../../../src/layers/notams/coordinates';
import { notamParts } from '../../../src/layers/notams/multipart';

/** The USNS security template repeats the facility, title and validity on every part.
 * Only join bodies after proving all envelopes belong to the same notice. */
function securityBody(raw: string, entry: TfrIndexEntry, interval: string) {
  if (raw.length > 64 * 1024 || entry.type !== 'SECURITY') return;
  const source = raw.replace(/\s+/g, ' ').trim();
  const parts = notamParts(source);
  if (!parts) return;
  const bodies: string[] = [];
  const header = '!FDC ' + entry.id + ' ' + entry.facility;
  let heading = '';
  for (const part of parts) {
    if (part.closing && !part.opening) return;
    const text = source.slice(part.start, part.end).trim();
    const prefix = part.opening ? header + ' ' + source.slice(part.opening.start, part.opening.end) : header;
    if (!text.startsWith(prefix + ' ') || !text.endsWith(' ' + interval)) return;
    const body = text.slice(prefix.length + 1, -interval.length - 1);
    if (!bodies.length) {
      const title = /^([A-Z]{2}\.\.AIRSPACE [A-Z .'-]{1,64}, [A-Z]{2}\.\.TEMPORARY FLIGHT) RESTRICTIONS?\. /.exec(body);
      if (!title) return;
      heading = title[1]!;
    }
    if (!body.startsWith(heading + ' ') || body.length <= heading.length + 1) return;
    bodies.push(body.slice(heading.length + 1));
  }
  return bodies.join(' ');
}

const introduction = 'PURSUANT TO 14 CFR 99.7, SPECIAL SECURITY INSTRUCTIONS, ALL ACFT FLT OPS ARE PROHIBITED: WI AN AREA DEFINED AS ';
const vertex = new RegExp('^' + NOTAM_COORDINATE.source);

/** Only the standard security warning and operating exceptions may surround
 * the prohibition. The contact center's hours do not schedule the area. */
function securityContext(before: string, after: string) {
  const warning = before.replace(/^RESTRICTIONS?\. (?:THIS NOTAM REPLACES NOTAM \d\/\d{4} DUE TO ADJUSTED BOUNDARY\. )?/, '');
  if (warning && (!warning.startsWith('PURSUANT TO 49 USC 40103(B)(3), ') || !warning.endsWith('POSES AN IMMINENT SECURITY THREAT. '))) return false;
  const exceptions = ' EXC AS SPECIFIED BLW AND/OR UNLESS AUTH BY ATC: ';
  if (after && (!after.startsWith(exceptions + 'A. APPROVED') || !/CTC FSS, TEL \d{3}-\d{3}-\d{4}\.$/.test(after))) return false;
  const context = warning + after.slice(exceptions.length).replace(/\bIS AVBL DLY FM \d{4}-\d{4} EASTERN, TEL /, '');
  const spatial = /\d{4,}[NS]|\d\s*(?:NMR?|FT)\b|\b(?:AREAS?|ARC|RADIUS|SECTOR|PORTION|NORTH|SOUTH|EAST|WEST|SFC|AGL|MSL|FL\d+)\b/;
  const qualification = /!|\d{4}-\d{4}|\d{10}|\b(?:ONLY|EXC|EXCEPT|EXCLUD\w*|EFFECTIVE|UNTIL|UTC|DAILY|DLY|CANCEL\w*|DELETE|DISREGARD|CHANGE|WHEN|UNLESS|PROHIBITED)\b/;
  return !spatial.test(context) && !qualification.test(context);
}

/** One continuous surface-based restriction with explicit DMS vertices. Never
 * collect coordinates from unrelated prose or use radial annotations as vertices. */
export function tfrTextBoundary(raw: string, entry: TfrIndexEntry, interval: string): Pick<TfrArea, 'textGeometry' | 'upper'> | undefined {
  const body = securityBody(raw, entry, interval);
  if (!body) return;
  const [before, definition, extra] = body.split(introduction);
  if (!definition || extra !== undefined || !before) return;
  const points: NotamCoordinate[] = [];
  let rest = definition;
  while (points.length < 64) {
    const match = vertex.exec(rest);
    const point = match && notamCoordinate(match);
    if (!point) return;
    points.push(point);
    const connector = /^(?: \([A-Z]{3}\d{6}(?:\.\d+)?\))? TO /.exec(rest.slice(match[0].length));
    if (!connector) return;
    rest = rest.slice(match[0].length + connector[0].length);
    if (rest.startsWith('THE POINT OF ORIGIN ')) break;
  }
  const limits = /^THE POINT OF ORIGIN SFC-([1-9]\d{0,4})FT (AGL|MSL) EFFECTIVE IMMEDIATELY UNTIL (\d{10}) UTC(?: \(\d{4} LOCAL \d\d\/\d\d\/\d\d\))?\./.exec(rest);
  if (!limits || limits[3] !== interval.slice(11)) return;
  if (!securityContext(before, rest.slice(limits[0].length))) return;
  if (new Set(points.map(p => p.join(','))).size !== points.length) return;
  const ring = polygon(points);
  if (!ring || ring.length > 8192) return;
  return { textGeometry: { type: 'Polygon', coordinates: [ring] }, upper: limits[1] + ' ft ' + limits[2] };
}
