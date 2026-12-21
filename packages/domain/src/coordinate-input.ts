// Match a complete pair before route punctuation can split its fields. The
// sticky expressions only run at token boundaries, never inside identifiers.
const degrees = String.raw`\d{1,3}(?:°\s*|\s+)`;
const minutes = String.raw`\d{1,2}(?:['′’]\s*|\s+)`;
const fraction = String.raw`\d{1,2}(?:\.\d+)?`;
// Leidos accepts two-digit longitude degrees in whole-minute pairs. Only
// unmarked compact minutes use its N/W defaults, never decimal or signed pairs.
const wholeMinutes = [
  /(\d{4})([NS]?)\/?(\d{4,5})([EW]?)(?=$|[\s,>/-]|\.(?!\d))/iy,
  /(\d{2}(?:\d{2})?)([NS])(\d{3}(?:\d{2})?)([EW])(?=$|[\s.,>/-])/iy,
];
const formats = [
  pairPattern(String.raw`${degrees}${minutes}${fraction}(?:["″”]|'')?`),
  pairPattern(String.raw`${degrees}${fraction}['′’]?`),
  pairPattern(String.raw`\d{1,3}(?:\.\d+)?°?`),
  pairPattern(String.raw`\d{4}(?:\d{2,3})?(?:\.\d+)?`, String.raw`\d{5}(?:\d{2,3})?(?:\.\d+)?`),
];

function pairPattern(latitude: string, longitude = latitude) {
  const angle = (body: string, directions: string) =>
    String.raw`((?:[${directions}]\s*)?[+−-]?${body}(?:\s*[${directions}])?)`;
  const separator = String.raw`(?:\s*[,/]\s*|\s+|(?<=[NS])|(?=[EW]\d))`;
  return new RegExp(String.raw`${angle(latitude, 'NS')}${separator}${angle(longitude, 'EW')}(?=$|[\s.,>/-])`, 'iy');
}

export function formatSeconds(total: number, width: number): string {
  // Decimal degrees such as 68.08375 can land just below an exact half-second.
  const seconds = Math.round(total + total * Number.EPSILON);
  return String(Math.floor(seconds / 3600)).padStart(width, '0') +
    String(Math.floor(seconds / 60) % 60).padStart(2, '0') + String(seconds % 60).padStart(2, '0');
}

function readAngle(text: string, width: number) {
  const directions = text.match(/[NSEW]/g) ?? [];
  const negative = /[−-]/.test(text);
  if (directions.length > 1 || negative && /[NE]/.test(text) || text.includes('+') && /[SW]/.test(text)) return;
  const hemispheres = width === 2 ? 'NS' : 'EW';
  const hemisphere = directions[0] ?? hemispheres[negative ? 1 : 0];
  const fields = text.match(/\d+(?:\.\d+)?/g)!;
  const digits = fields[0]!;
  const extra = digits.split('.')[0]!.length - width;
  if (extra === 1) return; // Three-digit latitude, including an out-of-range decimal pair.
  if (extra > 0) {
    // ForeFlight compact DDMM.mm, DDMMSS and DDMMSSs (tenths of a second).
    if (extra === 5 && digits.includes('.')) return;
    fields[0] = digits.slice(0, width);
    fields[1] = extra === 2 ? digits.slice(width) : digits.slice(width, width + 2);
    if (extra >= 4) fields[2] = extra === 5 ? String(Number(digits.slice(width + 2)) / 10) : digits.slice(width + 2);
  }
  const [degrees, minutes = 0, seconds = 0] = fields.map(Number);
  const total = degrees! * 3600 + minutes * 60 + seconds;
  if (minutes >= 60 || seconds >= 60 || total > (width === 2 ? 90 : 180) * 3600) return;
  return { text: formatSeconds(total, width) + hemisphere, precision: fields.length, marked: !!directions.length };
}

export function coordinateAt(input: string, offset: number) {
  if (!/[NS+−\d-]/i.test(input[offset] ?? '')) return;
  for (const format of wholeMinutes) {
    format.lastIndex = offset;
    const match = format.exec(input);
    if (!match || !!match[2] !== !!match[4]) continue; // Don't complete a half-typed hemisphere pair.
    const lat = match[1]!.padEnd(4, '0');
    const lon = match[3]!.length === 3 ? match[3] + '00' : match[3]!.padStart(5, '0');
    const latitude = readAngle(lat + (match[2] || 'N').toUpperCase(), 2);
    const longitude = readAngle(lon + (match[4] || 'W').toUpperCase(), 3);
    return { raw: match[0], token: latitude && longitude ? latitude.text + longitude.text : undefined };
  }
  for (const format of formats) {
    format.lastIndex = offset;
    const match = format.exec(input);
    if (!match) continue;
    const [raw, lat, lon] = match;
    // Two bare route numbers are ambiguous without a sign, decimal or comma.
    if (/^\d+\s+\d+(?:\.\d+)?$/.test(raw) || /^\d{1,3}\/\d+$/.test(raw)) continue;
    // A single direction prefix can be part of an airport ID (N12, 1W2).
    if (/^[NS]/i.test(lat!) && !/[EW]/i.test(lon!) || /^[EW]/i.test(lon!) && !/[NS]/i.test(lat!)) continue;
    const latitude = readAngle(lat!.toUpperCase(), 2);
    const longitude = readAngle(lon!.toUpperCase(), 3);
    const token = latitude && longitude && latitude.precision === longitude.precision &&
      latitude.marked === longitude.marked ? latitude.text + longitude.text : undefined;
    return { raw, token };
  }
  return undefined;
}

/** Import a single coordinate without accepting a trailing route or wrapping invalid angles. */
export function normalizeRouteCoordinate(input: string): string | undefined {
  const match = coordinateAt(input, 0);
  return match?.raw === input ? match.token : undefined;
}
