import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const digest = value => createHash('sha256').update(value).digest('hex');
const outside = source => ({ id: `${source}:outside`, name: 'Outside route', kind: source === 'Class_Airspace' ? 'D' : 'SUA',
  type: source === 'Class_Airspace' ? 'Class D' : 'MOA', sector: '', schedule: '', remarks: '', exclusion: false,
  floor: { reference: 'MSL', value: 0, label: '0 ft MSL' }, ceiling: { reference: 'MSL', value: 2500, label: '2,500 ft MSL' },
  bounds: [0, 0, 1, 1], rings: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]], attributes: {} });

/** Exercise the same immutable manifest and gzip delivery as the chart publisher. */
export function createAirspaceFixture() {
  let files, manifest, queries = 0, failure = false, gate, release;
  const prepare = volumes => {
    files = new Map();
    const datasets = ['Class_Airspace', 'Special_Use_Airspace'].map((id, index) => {
      const records = volumes[id]?.length ? volumes[id] : [outside(id)];
      const source = { id, url: `https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/ArcGIS/rest/services/${id}/FeatureServer/0`,
        updatedAt: 1793274474770, sha256: digest(JSON.stringify(records)), count: records.length };
      const raw = Buffer.from(JSON.stringify({ schemaVersion: 1, type: 'ZLayerAirspace', source, volumes: records }));
      const bytes = gzipSync(raw), sha256 = digest(bytes), file = `airspace-${index ? 'sua' : 'class'}-0-0.json.${sha256}.gz`;
      files.set(file, bytes);
      return { file, sha256, bytes: bytes.length, uncompressedBytes: raw.length, count: records.length,
        bounds: [Math.min(...records.map(v => v.bounds[0])), Math.min(...records.map(v => v.bounds[1])),
          Math.max(...records.map(v => v.bounds[2])), Math.max(...records.map(v => v.bounds[3]))],
        source, format: 'zlayer-airspace', compression: 'gzip' };
    });
    manifest = { schemaVersion: 1, type: 'ZLayerAirspaceManifest', horizontalDatum: 'WGS84',
      generatedAt: '2026-12-14T00:00:00.000Z', checkedAt: '2026-12-14T00:00:00.000Z', sources: datasets.map(d => d.source), datasets };
  };
  const reset = () => { release?.(); queries = 0; failure = false; gate = release = undefined; prepare({}); };
  reset();
  return { reset, async handle(request, response, path) {
    if (path === '/__test/airspace') {
      if (request.method === 'POST') {
        let body = ''; for await (const chunk of request) body += chunk;
        const data = JSON.parse(body);
        if (data.reset) reset();
        if (data.volumes) prepare(data.volumes);
        if (data.failure !== undefined) failure = data.failure;
        if (data.hold === true && !gate) gate = new Promise(resolve => { release = resolve; });
        if (data.hold === false) { release?.(); gate = release = undefined; }
      }
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ queries })); return true;
    }
    if (!path.startsWith('/chart-data/airspace/')) return false;
    queries++;
    if (gate) await gate;
    if (failure) { response.writeHead(failure === 404 ? 404 : 503).end('Airspace unavailable'); return true; }
    if (path.endsWith('/manifest.json')) {
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(manifest));
    } else {
      const bytes = files.get(path.split('/').at(-1));
      if (!bytes) response.writeHead(404).end();
      else { response.setHeader('Content-Type', 'application/gzip'); response.setHeader('Content-Length', bytes.length); response.end(bytes); }
    }
    return true;
  } };
}
