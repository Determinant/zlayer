import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  GeoPointFeature,
  ProcedureAirport,
  ProcedureCatalog,
  ProcedureRecord,
  ProcedureResourceRecord,
  ChartSupplementCatalog,
} from '@zlayer/contracts';

import { createPlatesController } from '../src/layers/plates/layer.js';
import type { ProcedureSelection } from '../src/layers/plates/data.js';
import { isProcedureSelection } from '../src/layers/plates/persistence';
import { resolvePlateNoticeContext } from '../src/layers/plates/page-context';
import { airportPlateGroups } from '../src/layers/plates/groups.js';
import { fetchChartSupplements, supplementSelections } from '../src/layers/plates/supplements.js';
import { withRegionPlates } from '../src/layers/plates/offline.js';
import { requiredSupplementTargets, supplementSnapshot } from '../src/layers/plates/supplement-snapshot';
import { fetchProcedureCatalog } from '../src/layers/plates/api';
import { createBrowserDownloads } from '../src/offline/browser-downloads';
import { cacheFixture } from './helpers/cache';
import { procedureCatalogGuard } from '../src/core/data/references';
import { jsonIdentity } from '../src/core/data/json-identity';
import { bookUrl, type CatalogResponse } from '@zlayer/contracts';
import type { DownloadPlan } from '../src/offline/downloads';
import { OFFLINE_REGIONS } from '../src/offline/regions';
import { snapshotFilesIncluded } from '../src/offline/plan-records';
import { isChartSupplementCatalog } from '@zlayer/contracts';

import {
  findProcedureAirport,
  groupProcedures,
  procedureSelection,
  procedureDocument,
} from '../src/layers/plates/data.js';

const approach: ProcedureRecord = {
  id: 'approach',
  kind: 'approach',
  name: 'RNAV (GPS) RWY 28L',
  sortOrder: 53525,
  pdfName: '05015R28L.PDF',
  pdfUrl: 'https://aeronav.faa.gov/d-tpp/2609/05015R28L.PDF',
  namedDestination: null,
  volumeTarget: { volumeId: 'SW2', section: null, printedPage: '94', pageIndex: 219 },
  source: {
    chartSequence: '53525',
    chartCode: 'IAP',
    userAction: null,
    changeNoticeFlag: null,
    changeNoticeSection: null,
    changeNoticePage: null,
    procedureId: '23139',
    twoColored: null,
    civil: null,
    faaComputerCode: null,
    copter: null,
    amendmentNumber: '1E',
    amendmentDate: '02/20/2025',
    extraFields: {},
  },
};
const deleted: ProcedureRecord = {
  ...approach,
  id: 'deleted',
  name: 'OLD APPROACH',
  source: { ...approach.source, userAction: 'D' },
};
const airport: ProcedureAirport = {
  id: 'KHWD',
  faaId: 'HWD',
  icaoId: 'KHWD',
  name: 'HAYWARD EXECUTIVE',
  city: 'HAYWARD',
  state: 'CA',
  volumeId: 'SW2',
  military: false,
  sortCode: '5015',
  procedures: [approach, deleted],
};
const catalog: ProcedureCatalog = {
  schemaVersion: 1,
  builderVersion: 1,
  cycle: '2609',
  effectiveDate: '2026-09-03',
  expirationDate: '2026-10-01',
  generatedAt: '2026-09-14T20:00:00Z',
  faaPdfBaseUrl: 'https://aeronav.faa.gov/d-tpp/2609/',
  sourceXml: { url: 'test', sha256: 'a'.repeat(64) },
  volumes: [{
    id: 'SW2',
    url: 'tpp-sw2.pdf',
    byteLength: 130_373_606,
    sha256: 'b'.repeat(64),
    pageCount: 560,
    resolvedTargetCount: 2,
    unresolvedTargetCount: 0,
  }],
  airports: [airport],
};
const feature: GeoPointFeature = {
  type: 'Feature',
  id: 'airport:5015',
  geometry: { type: 'Point', coordinates: [-122.12, 37.66] },
  properties: { faaId: 'HWD', icaoId: 'KHWD' },
};

const resource: ProcedureResourceRecord = { id: 'procedures', title: 'Plates', cycle: catalog.cycle,
    effectiveDate: catalog.effectiveDate, expirationDate: catalog.expirationDate,
    airportCount: 1, sourceAirportCount: 1, procedureCount: 2, sourceProcedureCount: 2,
    url: `https://charts.test/build-identity/catalog.json?v=${encodeURIComponent(catalog.generatedAt)}` };

test('a saved TPP export rejects a replacement build with the same dates and counts', async t => {
  const { stored } = cacheFixture(t);
  const replacement = { ...catalog, generatedAt: '2026-09-17T00:00:00Z',
    volumes: catalog.volumes.map(volume => ({ ...volume, url: '/replacement.pdf', sha256: 'c'.repeat(64) })) };
  assert.equal(procedureCatalogGuard(resource)(replacement), false);
  const pinned = { ...resource, jsonSha256: jsonIdentity(catalog) };
  assert.equal(procedureCatalogGuard(pinned)({ ...replacement, generatedAt: catalog.generatedAt }), false,
    'content-pinned selections reject changed books even if the timestamp was reused');
  stored.set(resource.url, Response.json(replacement));
  const manager = createBrowserDownloads(async () => {});
  assert.equal(await manager.backend.referencesReady({ id: 'build-identity', regionId: 'us-CA', title: 'California',
    revision: catalog.effectiveDate, files: [], references: [resource] }), false);
  t.mock.method(globalThis, 'fetch', async () => Response.json(replacement));
  await assert.rejects(fetchProcedureCatalog(resource), /invalid document/);
  assert.deepEqual(await stored.get(resource.url)!.clone().json(), replacement,
    'rejected acquisition does not mutate storage based on an earlier inspection');
  t.mock.method(globalThis, 'fetch', async () => Response.json(catalog));
  assert.deepEqual(await fetchProcedureCatalog(resource), catalog, 'the exact saved build remains retryable');
});

test('offline plate verification and ordinary loading enforce the same manifest expectations', async t => {
  const { stored } = cacheFixture(t);
  const resource: ProcedureResourceRecord = { id: 'procedures', title: 'Plates', cycle: catalog.cycle,
    effectiveDate: catalog.effectiveDate, expirationDate: catalog.expirationDate,
    airportCount: 1, sourceAirportCount: 1, procedureCount: 2, sourceProcedureCount: 2,
    url: `https://charts.test/tpp/catalog.json?v=${encodeURIComponent(catalog.generatedAt)}` };
  const manager = createBrowserDownloads(async () => { throw new Error('No PDF transfer during verification'); });
  const selection = (reference: ProcedureResourceRecord): DownloadPlan => ({
    id: 'guard-test', regionId: 'us-CA', title: 'California', revision: catalog.effectiveDate, files: [], references: [reference],
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(catalog));
  for (const change of [
    { cycle: '2610' }, { expirationDate: '2026-10-29' },
    { airportCount: 2, sourceAirportCount: 2 }, { procedureCount: 3, sourceProcedureCount: 3 },
  ]) {
    const expected = { ...resource, ...change };
    stored.set(resource.url, Response.json(catalog));
    assert.equal(await manager.backend.referencesReady(selection(expected)), false);
    await assert.rejects(fetchProcedureCatalog(expected), /invalid document/);
    assert.deepEqual(await stored.get(resource.url)!.clone().json(), catalog,
      'a mismatched reader must not delete another reader’s valid export');
    assert.equal(await manager.backend.referencesReady(selection(expected)), false);
  }
  stored.set(resource.url, Response.json(catalog));
  assert.equal(await manager.backend.referencesReady(selection(resource)), true);
  assert.deepEqual(await fetchProcedureCatalog(resource), catalog);
  assert.equal(fetch.mock.calls.length, 4, 'verification and the valid ordinary load are cache-only');
});

test('finds an airport and groups only current procedures', () => {
  assert.equal(findProcedureAirport(catalog, feature), airport);
  for (const properties of [{ icaoId: ' khwd ' }, { faaId: ' hwd ' }, { ident: ' hwd ' }]) {
    assert.equal(findProcedureAirport(catalog, { ...feature, properties }), airport);
  }
  assert.deepEqual(groupProcedures(airport).map((group) => [
    group.title,
    group.procedures.map((procedure) => procedure.id),
  ]), [['Approaches', ['approach']]]);
});

const supplements: ChartSupplementCatalog = {
  schemaVersion: 2, builderVersion: 2, generatedAt: catalog.generatedAt,
  effectiveDate: '2026-09-03', expirationDate: '2026-10-29', sourceXml: catalog.sourceXml,
  volumes: [{ id: 'SW', url: 'cs-sw.pdf', pageCount: 831, byteLength: 49_209_653, sha256: 'c'.repeat(64) }],
  airports: [{ faaId: 'HWD', name: 'HAYWARD EXEC', city: 'HAYWARD', state: 'CALIFORNIA',
    volumeId: 'SW', printedPage: '174', pageIndex: 175 }],
  expected: [{ faaId: 'HWD', state: 'CALIFORNIA', volumeId: 'SW', printedPage: '174' }],
};
const supplementResource = { catalog: supplements, url: '/chart-data/2026-09-03/cs/catalog.json' };

test('typed airport identities win over aliases and equal matches cannot depend on publication order', () => {
  const alias = { ...airport, id: 'OTHER', icaoId: 'KOTH', faaId: 'KHWD' };
  const conflict = { ...alias, faaId: 'HWD' };
  for (const other of [alias, conflict, { ...airport, faaId: 'OTHER' }]) {
    assert.equal(findProcedureAirport({ ...catalog, airports: [other] }, feature), undefined);
  }
  const partial = { ...airport, icaoId: null };
  assert.equal(findProcedureAirport({ ...catalog, airports: [partial] }, feature), partial);
  assert.equal(findProcedureAirport({ ...catalog, airports: [partial, partial, airport] }, feature), airport);
  assert.equal(findProcedureAirport({ ...catalog, airports: [airport, partial, airport] }, feature), 'ambiguous');
  const wrong = { ...supplements, airports: [{ ...supplements.airports[0]!, faaId: 'KHWD' }] };
  for (const properties of [feature.properties, { icaoId: 'KHWD', ident: 'KHWD' }, { faaId: 'OTHER', ident: 'KHWD' }]) {
    assert.deepEqual(supplementSelections(wrong, { ...feature, properties }, supplementResource.url, 'https://zlayer.test/'), []);
  }
  for (const airports of [[alias, airport], [airport, alias]]) {
    const current = { ...catalog, airports };
    assert.equal(findProcedureAirport(current, { ...feature, properties: { icaoId: 'KHWD' } }), airport);
    assert.equal(findProcedureAirport(current, { ...feature, properties: { ident: 'KHWD' } }), 'ambiguous');
  }
  const current = { ...catalog, airports: [conflict, airport] };
  assert.equal(findProcedureAirport(current, feature), airport);
  assert.deepEqual(airportPlateGroups({ ...feature, properties: { faaId: 'HWD' } }, { catalog: current, url: '/tpp' },
    undefined, 'https://zlayer.test/'), { groups: [], ambiguous: true });
  const extra = { ...supplements, airports: [...supplements.airports, { ...supplements.airports[0]!, faaId: 'KHWD' }] };
  const rows = supplementSelections(extra, feature, supplementResource.url, 'https://zlayer.test/');
  assert.ok(rows !== 'ambiguous');
  assert.deepEqual(rows.map(row => row.selection.procedure.id), ['cs:HWD:SW:175']);
  assert.equal(supplementSelections(extra, { ...feature, properties: { icaoId: 'KHWD', ident: 'HWD' } },
    supplementResource.url, 'https://zlayer.test/'), 'ambiguous');
});

test('plate selections keep only reader fields and reject invalid persisted identities and targets', () => {
  const selected = procedureSelection(catalog, airport, approach, '/tpp', 'https://zlayer.test/');
  assert.deepEqual(selected.airport, { id: airport.id });
  assert.deepEqual(selected.procedure, { id: approach.id, name: approach.name, kind: approach.kind });
  assert.ok(isProcedureSelection(selected));
  assert.ok(isProcedureSelection({ ...selected, airport, procedure: approach }), 'legacy selections still open');
  assert.ok(!isProcedureSelection({ ...selected, procedure: { ...selected.procedure, kind: 'unknown' } }));
  for (const patch of [{ source: ['combined-volume'] }, { pageIndex: selected.document.pageCount }, { sha256: 'bad' }]) {
    assert.ok(!isProcedureSelection({ ...selected, document: { ...selected.document, ...patch } }));
  }
});

test('plate notice lookup indexes one immutable catalog once and rechecks the book identity', () => {
  let reads = 0;
  const counted = { ...catalog, get airports() { reads++; return [airport]; } };
  const selected = procedureSelection(counted, airport, approach, resource.url, 'https://zlayer.test/', resource);
  for (let i = 0; i < 10; i++) assert.equal(resolvePlateNoticeContext(selected, selected.document.pageIndex, counted).procedure, approach);
  assert.equal(reads, 1);
  for (const patch of [{ sha256: 'a'.repeat(64) }, { url: 'https://other.test/' }, { pageCount: 1000 }]) {
    assert.equal(resolvePlateNoticeContext({ ...selected, document: { ...selected.document, ...patch } },
      selected.document.pageIndex, counted).status, 'unavailable');
  }
});

test('schema 3 regional supplement snapshots retain published targets and book identities', () => {
  const { expected: _removed, ...withoutExpected } = supplements;
  const current: ChartSupplementCatalog = { ...withoutExpected, schemaVersion: 3, builderVersion: 3 };
  const region = OFFLINE_REGIONS.find(region => region.code === 'CA')!;
  const identifiers = new Set(['HWD']);
  const targets = requiredSupplementTargets(current, region, identifiers);
  const snapshot = supplementSnapshot(current, region, identifiers)!;
  assert.deepEqual(targets.map(target => target.faaId), ['HWD']);
  assert.equal(isChartSupplementCatalog(snapshot, current.effectiveDate), true);
  assert.deepEqual(snapshot.volumes, current.volumes);
  assert.equal('expected' in snapshot, false);
});

test('procedures and supplements use the same normalized feature aliases', () => {
  const selected = { ...feature, properties: { icaoId: ' ', faaId: ' hwd ', ident: 'HWD' } };
  const { groups } = airportPlateGroups(selected, { catalog, url: '/procedures/catalog.json' },
    supplementResource, 'https://zlayer.test/');
  assert.deepEqual(groups.map(group => group.id), ['airport-diagram', 'approach']);
  assert.equal(groups[0]!.plates[0]!.selection.procedure.name, 'Chart Supplement');
  assert.equal(groups[0]!.plates[0]!.selection.airport.id, 'HWD');
  assert.equal(groups[1]!.plates[0]!.selection.procedure.id, approach.id);
});

test('the airport plate list folds only reachable continuation pages into their first chart', () => {
  const base = { ...approach, id: 'anaheim', kind: 'departure' as const, name: 'ANAHEIM TWO',
    source: { ...approach.source, chartCode: 'DP', procedureId: '11539', amendmentNumber: null },
    volumeTarget: { ...approach.volumeTarget!, pageIndex: 604 } };
  const continuation = (part: number) => ({ ...base, id: `anaheim-${part}`,
    name: `ANAHEIM TWO, CONT.${part}`, volumeTarget: { ...base.volumeTarget, pageIndex: 604 + part } });
  const second = continuation(1), third = continuation(2);
  const list = (procedures: ProcedureRecord[]) => airportPlateGroups(feature,
    { catalog: { ...catalog, airports: [{ ...airport, procedures }] }, url: '/tpp/catalog.json' },
    undefined, 'https://zlayer.test/').groups[0]!.plates;
  const folded = list([base, second, third]);
  assert.equal(folded.length, 1);
  assert.equal(folded[0]!.selection.procedure.name, 'ANAHEIM TWO');
  assert.equal(folded[0]!.selection.document.pageIndex, 604);
  assert.equal(folded[0]!.detail, 'DP · 3 pages');
  assert.deepEqual(list([base, third]).map(row => row.selection.procedure.name),
    ['ANAHEIM TWO', 'ANAHEIM TWO, CONT.2'], 'a missing page keeps the continuation visible');
  assert.equal(list([base, { ...second, volumeTarget: null }]).length, 2,
    'individual PDFs cannot be reached through the book page control');
  assert.equal(list([base, { ...second, source: { ...second.source, procedureId: 'other' } }]).length, 2);
  assert.equal(list([base, { ...second, source: { ...second.source, userAction: 'D' } }]).length, 1);
});

test('supplement selections prefer normalized ICAO and fall back to the matched catalog airport', () => {
  for (const [properties, expected] of [
    [{ icaoId: ' khwd ', faaId: ' hwd ' }, 'KHWD'],
    [{ icaoId: ' ', faaId: 'HWD' }, 'HWD'],
    [{ icaoId: 'KHWD', ident: 'HWD' }, 'KHWD'],
    [{ ident: ' hwd ' }, 'HWD'],
  ] as const) {
    const rows = supplementSelections(supplements, { ...feature, properties }, supplementResource.url, 'https://zlayer.test/');
    assert.ok(rows !== 'ambiguous');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.selection.airport.id, expected);
    assert.equal(rows[0]!.selection.procedure.id, 'cs:HWD:SW:175');
  }
});

test('saved supplement metadata stays independent of refreshed catalogs and requires its exact books', async t => {
  const { stored } = cacheFixture(t);
  const url = 'https://charts.test/2026-09-03/cs/catalog.json';
  const volume = supplements.volumes[0]!;
  const plan: DownloadPlan = { id: 'supplements', regionId: 'us-CA', title: 'California', revision: '2026-09-03',
    files: [{ kind: 'pdf', url: bookUrl(volume, url), byteLength: volume.byteLength, sha256: volume.sha256 }],
    references: [{ id: 'chart-supplements', url, snapshot: supplements }],
  };
  const manager = createBrowserDownloads(async () => {});
  stored.set(url, Response.json({ ...supplements, volumes: [{ ...volume, sha256: 'd'.repeat(64) }] }));
  assert.equal(await manager.backend.referencesReady(plan), true);
  stored.clear();
  assert.equal(await manager.backend.referencesReady(plan), true, 'the saved page targets are self-contained');
  assert.equal(await manager.backend.referencesReady({ ...plan, files: [] }), false);
  assert.equal(await manager.backend.referencesReady({ ...plan,
    files: [{ ...plan.files[0]!, kind: 'pdf', sha256: 'd'.repeat(64), byteLength: volume.byteLength }],
  }), false);
  assert.equal(await manager.backend.referencesReady({ ...plan, revision: '2026-11-26' }), false);
});

test('regional plates include individual-only PDFs, share books, and reject genuinely unresolved book targets', () => {
  const region = OFFLINE_REGIONS.find(region => region.code === 'CA')!;
  const plan: DownloadPlan = { id: 'bay', regionId: 'bay', title: 'Bay', revision: catalog.effectiveDate, files: [], references: [] };
  const feed: CatalogResponse = { schemaVersion: 1, revision: catalog.effectiveDate, generatedAt: catalog.generatedAt,
    charts: [], navigation: [], weather: [], procedures: { id: 'procedures', title: 'Plates', cycle: catalog.cycle,
      effectiveDate: catalog.effectiveDate, expirationDate: catalog.expirationDate, airportCount: 1, sourceAirportCount: 1,
      procedureCount: 2, sourceProcedureCount: 2, url: '/chart-data/2026-09-03/tpp/catalog.json' } };
  // Pacific procedures and supplements intentionally reference the same physical book.
  const sharedBook = { ...catalog.volumes[0]!, url: 'https://charts.test/cs/cs-pac.pdf' };
  const sharedSupplements = { ...supplements, volumes: [{ ...sharedBook, id: 'SW' }] };
  const index = { airports: [feature], procedures: { ...catalog, volumes: [sharedBook] }, supplements: sharedSupplements };
  const result = withRegionPlates(plan, region, index, feed, 'https://zlayer.test/');
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0]!.byteLength, catalog.volumes[0]!.byteLength);
  assert.match(result.files[0]!.url, /sha256=b{64}/);
  assert.equal(result.references.length, 2);
  assert.equal(snapshotFilesIncluded(result), true);
  assert.equal(snapshotFilesIncluded({ ...result, references: result.references.filter(r => r.id !== 'chart-supplements') }), false,
    'removing the entire supplement snapshot must not erase the regional requirement');
  const northeastTarget = { faaId: 'JFK', state: 'NEW YORK', volumeId: 'NE', printedPage: '100' };
  const partial = { ...sharedSupplements, volumes: [{ ...sharedSupplements.volumes[0]!, id: 'NE' }],
    airports: [{ ...supplements.airports[0]!, ...northeastTarget }],
    expected: [...supplements.expected!, northeastTarget] };
  assert.equal(isChartSupplementCatalog(partial), true, 'partial catalogs remain usable for browsing');
  assert.throws(() => withRegionPlates(plan, region, { ...index, supplements: partial }, feed, 'https://zlayer.test/'),
    /Chart Supplement coverage is incomplete \(SW\)/);
  assert.doesNotThrow(() => withRegionPlates(plan, OFFLINE_REGIONS.find(r => r.code === 'NY')!,
    { ...index, supplements: partial }, feed, 'https://zlayer.test/'), 'an unrelated missing book does not block a covered region');
  assert.equal(withRegionPlates(plan, OFFLINE_REGIONS.find(region => region.code === 'NY')!, index, feed, 'https://zlayer.test/').files.length, 0);
  assert.equal(withRegionPlates(plan, region, { ...index, airports: [] }, feed, 'https://zlayer.test/').files.length, 1,
    'catalog state membership includes books even when NASR has no matching airport');
  assert.equal(result.id, plan.id, 'adding mandatory books preserves the full-region selection identity');
  assert.equal(withRegionPlates(plan, region, { ...index,
    airports: [{ ...feature, geometry: { type: 'Point', coordinates: [-119.7681, 39.4991] }, properties: { ...feature.properties, state: 'NV' } }],
    procedures: { ...index.procedures, airports: [{ ...airport, state: 'NV' }] },
    supplements: { ...sharedSupplements, airports: [{ ...supplements.airports[0]!, state: 'NEVADA' }],
      expected: [{ ...supplements.expected![0]!, state: 'NEVADA' }] },
  }, feed, 'https://zlayer.test/').files.length, 0, 'neighboring state books are not selected merely by the chart rectangle');
  const pacific = { ...index,
    airports: [{ ...feature, geometry: { type: 'Point' as const, coordinates: [144.8, 13.49] as [number, number] }, properties: { ...feature.properties, state: 'GU' } }],
    procedures: { ...index.procedures, airports: [{ ...airport, state: 'XX' }] },
    supplements: { ...sharedSupplements, airports: [{ ...supplements.airports[0]!, state: 'GUAM' }],
      expected: [{ ...supplements.expected![0]!, state: 'GUAM' }] },
  };
  assert.equal(withRegionPlates(plan, OFFLINE_REGIONS.find(r => r.code === 'GU')!, pacific, feed, 'https://zlayer.test/').files.length, 1,
    'Pacific XX procedures use NASR territory membership and share their supplement book');
  const missing = { ...catalog, airports: [{ ...airport, procedures: [{ ...approach, volumeTarget: null }] }] };
  const fallbackPlan = withRegionPlates(plan, region, { ...index, procedures: missing }, feed, 'https://zlayer.test/');
  const fallback = fallbackPlan.files.find(file => file.kind === 'faa-pdf')!;
  assert.equal(fallback.url, procedureDocument(missing, missing.airports[0]!.procedures[0]!, feed.procedures!.url, 'https://zlayer.test/').url,
    'regional downloads and the PDF.js viewer must share exactly one cache key');
  assert.equal(fallback.byteLength, undefined, 'do not invent a size or publisher checksum');
  const shared = { ...missing, airports: [...missing.airports, { ...missing.airports[0]!, id: 'KOTHER' }] };
  assert.equal(withRegionPlates(plan, region, { ...index, procedures: shared }, feed, 'https://zlayer.test/')
    .files.filter(file => file.kind === 'faa-pdf').length, 1, 'shared individual PDFs are downloaded once');
  const unresolved = { ...catalog, airports: [{ ...airport, procedures: [{ ...approach,
    volumeTarget: { ...approach.volumeTarget!, pageIndex: null } }] }] };
  assert.throws(() => withRegionPlates(plan, region, { ...index, procedures: unresolved }, feed, 'https://zlayer.test/'), /unresolved book page/);
});

test('places CS immediately after airport diagrams and before approaches, with its own dates', () => {
  const withDiagram = { ...catalog, airports: [{ ...airport, procedures: [approach,
    { ...approach, id: 'diagram', kind: 'airport-diagram' as const, name: 'AIRPORT DIAGRAM' }] }] };
  const { groups } = airportPlateGroups(feature,
    { catalog: withDiagram, url: '/chart-data/2026-09-03/tpp/catalog.json' }, supplementResource, 'http://localhost/');
  assert.deepEqual(groups.map(g => [g.title, g.plates.map(p => p.selection.procedure.name)]), [
    ['Airport', ['AIRPORT DIAGRAM', 'Chart Supplement']], ['Approaches', ['RNAV (GPS) RWY 28L']],
  ]);
  const cs = groups[0]!.plates[1]!.selection;
  assert.equal(cs.document.source, 'chart-supplement');
  assert.equal(cs.document.pageIndex, 175);
  assert.equal(cs.document.nativeUrl.endsWith('#page=176'), true);
  assert.equal(new URL(cs.document.url).pathname, '/chart-data/2026-09-03/cs/cs-sw.pdf');
  assert.equal(new URL(cs.document.url).searchParams.get('sha256'), 'c'.repeat(64));
  assert.equal(cs.expirationDate, '2026-10-29');
  assert.equal(groups[0]!.plates[1]!.detail, 'CS SW · Page 174');
});

test('CS is available without TPPs or an airport diagram; different airports share one book cache key', () => {
  const { groups } = airportPlateGroups(feature, undefined, supplementResource, 'http://localhost/');
  assert.deepEqual(groups.map(g => g.title), ['Airport']);
  const hwd = groups[0]!.plates[0]!.selection.document;
  const other = { ...supplements, airports: [{ ...supplements.airports[0]!, faaId: 'SQL', printedPage: '219', pageIndex: 220 }] };
  const sql = airportPlateGroups({ ...feature, properties: { faaId: 'SQL' } }, undefined,
    { ...supplementResource, catalog: other }, 'http://localhost/').groups[0]!.plates[0]!.selection.document;
  assert.equal(hwd.url, sql.url);
  assert.notEqual(hwd.pageIndex, sql.pageIndex);
  assert.deepEqual(airportPlateGroups({ ...feature, properties: { faaId: 'ZZZ' } }, undefined,
    supplementResource, 'http://localhost/').groups, []);
});

test('supplement metadata coalesces, revalidates, retries missing feeds, and never preloads PDFs', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let missing = true;
  let requests = 0;
  globalThis.fetch = async (input, init) => {
    requests++;
    assert.equal(String(input).endsWith('/cs/catalog.json'), true);
    assert.equal(init?.cache, 'no-store');
    return missing ? new Response(null, { status: 404 }) : Response.json(supplements);
  };
  assert.equal(await fetchChartSupplements('2026-09-03'), undefined);
  missing = false;
  const [a, b] = await Promise.all([fetchChartSupplements('2026-09-03'), fetchChartSupplements('2026-09-03')]);
  assert.equal(a, b);
  assert.deepEqual(a, supplements);
  assert.equal(requests, 2);
  const corrected = { ...supplements, generatedAt: '2026-09-04T00:00:00Z',
    volumes: supplements.volumes.map(volume => ({ ...volume, sha256: 'd'.repeat(64),
      url: `cs-sw.${'d'.repeat(64)}.pdf` })) };
  globalThis.fetch = async () => { requests++; return Response.json(corrected); };
  assert.deepEqual(await fetchChartSupplements('2026-09-03'), corrected);
  assert.equal(requests, 3, 'a successful read must not pin a mutable catalog for the session');
});

test('rejects failed or invalid supplement feeds and allows retry', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => new Response(null, { status: 503 });
  await assert.rejects(fetchChartSupplements('2026-10-01'), /503/);
  globalThis.fetch = async () => Response.json({ ...supplements, expirationDate: '2026-10-01' });
  await assert.rejects(fetchChartSupplements('2026-10-01'), /Chart Supplement catalog returned an invalid document/);
  globalThis.fetch = async () => Response.json(supplements);
  assert.deepEqual(await fetchChartSupplements('2026-10-01'), supplements);
});

test('prefers a verified combined-volume page over the individual URL', () => {
  assert.deepEqual(procedureDocument(
    catalog,
    approach,
    '/chart-data/2026-09-03/tpp/catalog.json',
    'http://localhost:4173/',
  ), {
    url: `http://localhost:4173/chart-data/2026-09-03/tpp/tpp-sw2.pdf?sha256=${'b'.repeat(64)}&bytes=130373606`,
    nativeUrl: `http://localhost:4173/chart-data/2026-09-03/tpp/tpp-sw2.pdf?sha256=${'b'.repeat(64)}&bytes=130373606#page=220`,
    pageIndex: 219,
    pageCount: 560,
    byteLength: 130_373_606,
    sha256: 'b'.repeat(64),
    source: 'combined-volume',
  });
});

test('resolves relative FAA fallbacks and encodes named destinations', () => {
  const fallback = {
    ...approach,
    pdfUrl: '05015R28L.PDF',
    namedDestination: 'HWD MINIMUMS',
    volumeTarget: null,
  };
  assert.deepEqual(procedureDocument(
    catalog,
    fallback,
    '/chart-data/2026-09-03/tpp/catalog.json',
    'http://localhost:4173/',
  ), {
    url: 'https://aeronav.faa.gov/d-tpp/2609/05015R28L.PDF?v=2026-09-14T20%3A00%3A00Z',
    nativeUrl: 'https://aeronav.faa.gov/d-tpp/2609/05015R28L.PDF#nameddest=HWD%20MINIMUMS',
    pageIndex: 0,
    namedDestination: 'HWD MINIMUMS',
    source: 'faa-individual',
  });
});


test('plates owns selection and ignores a closing callback from a replaced plate', () => {
  const layer = createPlatesController();
  const selection: ProcedureSelection = {
    airport,
    procedure: approach,
    document: procedureDocument(catalog, approach, '/tpp/catalog.json', 'http://localhost/'),
    cycle: catalog.cycle,
    effectiveDate: catalog.effectiveDate,
    expirationDate: catalog.expirationDate,
  };
  let changes = 0;
  const unsubscribe = layer.subscribe(() => { changes += 1; });
  assert.equal(layer.getSnapshot().selection, undefined);
  layer.open(selection);
  const first = layer.getSnapshot();
  const replacement = { ...selection, procedure: { ...approach, id: 'another-plate' } };
  layer.open(replacement);
  const second = layer.getSnapshot();
  assert.equal(second.selection, replacement);
  assert.notEqual(second.requestId, first.requestId);
  layer.close(first.requestId);
  assert.equal(layer.getSnapshot(), second);
  assert.equal(changes, 2);
  layer.close(second.requestId);
  assert.equal(layer.getSnapshot().selection, undefined);
  layer.close();
  assert.equal(changes, 3);
  unsubscribe();
  layer.open(selection);
  assert.ok(layer.getSnapshot().requestId > second.requestId);
  assert.equal(changes, 3);
});
