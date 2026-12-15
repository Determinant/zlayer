import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { AIRPORT_STATIONS_SOURCE, isAirportStations, isRecord,
  type AirportStation, type AirportStations } from '@zlayer/contracts';

/** One daily worldwide service reference. Keep the international map list
 * compatible while supplying US stations for report selection. */
export async function readAirportStations(compressed: Buffer, publishedAt: number, checkedAt: number): Promise<AirportStations> {
  const bytes = await promisify(gunzip)(compressed, { maxOutputLength: 8 * 1024 * 1024 });
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!Array.isArray(value) || !value.length || value.length > 20000) throw new Error('Invalid AWC station collection');
  const stations: AirportStation[] = [], usStations: AirportStation[] = [], unlocated: string[] = [], seen = new Set<string>();
  for (const s of value) {
    if (!isRecord(s) || !Array.isArray(s.siteType) || !s.siteType.every(t => typeof t === 'string')) throw new Error('Invalid AWC station record');
    if (typeof s.icaoId !== 'string' || !/^[A-Z]{4}$/.test(s.icaoId) || typeof s.country !== 'string' ||
      !/^[A-Z]{2}$/.test(s.country) || !s.siteType.some(t => t === 'METAR' || t === 'TAF')) continue;
    if (seen.has(s.icaoId)) throw new Error('Duplicate AWC station identity');
    seen.add(s.icaoId);
    if (typeof s.lat !== 'number' || !Number.isFinite(s.lat) || Math.abs(s.lat) > 90 ||
      typeof s.lon !== 'number' || !Number.isFinite(s.lon) || Math.abs(s.lon) > 180) { unlocated.push(s.icaoId); continue; }
    (s.country === 'US' ? usStations : stations).push({ id: s.icaoId, name: typeof s.site === 'string' && s.site.trim() && s.site !== 'UNK' ? s.site : s.icaoId,
      country: s.country, ...(typeof s.state === 'string' && s.state ? { state: s.state } : {}),
      coordinates: [s.lon, s.lat], ...(typeof s.elev === 'number' && Number.isFinite(s.elev) && s.elev >= -500 && s.elev <= 9000 ? { elevationM: s.elev } : {}),
      metar: s.siteType.includes('METAR'), taf: s.siteType.includes('TAF') });
  }
  stations.sort((a, b) => a.id.localeCompare(b.id)); usStations.sort((a, b) => a.id.localeCompare(b.id)); unlocated.sort();
  const result: AirportStations = { schemaVersion: 1, source: AIRPORT_STATIONS_SOURCE,
    sourceHash: createHash('sha256').update(bytes).digest('hex'), publishedAt, checkedAt, stations, usStations, unlocated };
  if (!stations.length && !usStations.length || !isAirportStations(result))
    throw new Error('Invalid AWC airport station catalog');
  return result;
}
