import type { GeoPointFeature } from '@zlayer/contracts';
import { featureIdentifiers } from './features.js';
import { coordinateAt } from './coordinate-input.js';
import { parseRadialDefinition, radialDefinitionText } from './radial-position.js';

export const ROUTE_DELIMITER = /[\s.,>\-/]/;

// A latitude/longitude slash belongs to the coordinate, including an unfinished
// longitude while typing. Other slashes remain ordinary route separators.
const ROUTE_PARTS = /\d{4}(?:\d{2})?[NS]\/\d*[EW]?(?=$|[\s.,>\-/])|(?=[A-Z0-9]{0,7}[A-Z])[A-Z0-9]{2,8}\/\d*(?:\.\d*)?[RMT]?(?:\/\d*(?:\.\d*)?)?(?=$|[\s.,>\-/])|[^\s.,>\-/]+|[\s.,>\-/]/y;

function routeTextParts(input: string): string[] {
  const text = input.toUpperCase(), parts: string[] = [];
  for (let offset = 0; offset < text.length;) {
    // A hyphen attached to the preceding waypoint is a route separator.
    const joined = text[offset] === '-' && offset > 0 && !ROUTE_DELIMITER.test(text[offset - 1]!);
    const coordinate = joined ? undefined : coordinateAt(text, offset);
    if (coordinate) {
      parts.push(coordinate.token ?? coordinate.raw);
      offset += coordinate.raw.length;
    } else {
      ROUTE_PARTS.lastIndex = offset;
      const part = ROUTE_PARTS.exec(text)![0];
      // A slash followed by a decimal latitude can look like a partial radial.
      const slash = part.indexOf('/');
      const routePart = slash > 0 && !parseRadialDefinition(part) && coordinateAt(text, offset + slash + 1)?.token
        ? part.slice(0, slash) : part;
      parts.push(routePart);
      offset += routePart.length;
    }
  }
  return parts;
}

const isDelimiter = (part: string): boolean => part.length === 1 && ROUTE_DELIMITER.test(part);

/** Keep signs, decimal points and separators editable until both angles are present. */
export function hasRouteDelimiter(input: string): boolean {
  if (!ROUTE_DELIMITER.test(input)) return false;
  // Short airport identifiers such as 1S2 and N12 use ordinary delimiters.
  if (!/^[\dNSWE]{3}[\s,/-]/i.test(input) && /^(?:[NS]\s*)?[+−-]?(?:\d[\d.,°'′’"″”+−NSWE\s/-]*)?$/i.test(input)) {
    const pair = coordinateAt(input, 0);
    if (!pair || pair.raw === input || input === pair.raw + '.' && /\d$/.test(pair.raw)) return false;
    if (input === pair.raw + ' ' && /[NS]/i.test(pair.raw) && !/[EW]/i.test(pair.raw)) return false;
  }
  return routeTextParts(input).some(isDelimiter);
}

export function routeTokensFromText(input: string): string[] {
  return routeTextParts(input)
    .filter(part => !isDelimiter(part) && part !== 'DCT' && part !== 'DIRECT')
    .map(token => {
      const radial = parseRadialDefinition(token);
      return radial ? radialDefinitionText(radial) : token;
    });
}

export function normalizeRouteToken(value: string): string {
  return value.trim().toUpperCase();
}

export function routeTokenForFeature(feature: GeoPointFeature): string {
  // A display name is not a route identifier: it can create several tokens and
  // displace every pin after a map edit. Skip blank aliases before trying the next.
  for (const token of featureIdentifiers(feature)) {
    if (feature.properties.kind === 'coordinate' && parseRadialDefinition(token)) return token;
    if (!ROUTE_DELIMITER.test(token) && token !== 'DCT' && token !== 'DIRECT') return token;
  }
  return '';
}
