import { bookUrl, isNotamAirportQuery, type NotamAirportQuery, type ProcedureAirport, type ProcedureCatalog, type ProcedureRecord } from '@zlayer/contracts';
import type { ProcedureSelection } from './data';

export type PlateNoticeContext = { key: string; status: 'resolved' | 'loading' | 'unavailable' | 'not-procedure';
  airport?: NotamAirportQuery; airportName?: string; procedure?: ProcedureRecord;
  /** Stable list from the pinned catalog; coverage excludes deleted entries. */
  procedures?: readonly ProcedureRecord[];
  /** Exact indexed sections on a shared minimums page; never inferred nearby airports. */
  choices?: PlateNoticeContext[]; sharedPage?: boolean;
  cycle: string; effectiveDate: string; expirationDate: string };
const sharedKinds = new Set(['takeoff-minimums', 'diverse-vector-area', 'radar-minimums']);

export function procedureNoticeContext(selection: ProcedureSelection, airport: ProcedureAirport, procedure: ProcedureRecord,
  key = `${selection.catalog?.jsonSha256 ?? selection.catalog?.url}|${procedure.id}`): PlateNoticeContext {
  const query = { ...(airport.faaId ? { faaId: airport.faaId.trim().toUpperCase() } : {}),
    ...(airport.icaoId ? { icaoId: airport.icaoId.trim().toUpperCase() } : {}) };
  const context = { key, cycle: selection.cycle, effectiveDate: selection.effectiveDate, expirationDate: selection.expirationDate };
  if (!isNotamAirportQuery(query)) return { ...context, status: 'unavailable' };
  return { ...context, status: ['approach', 'departure', 'arrival'].includes(procedure.kind) || sharedKinds.has(procedure.kind) ? 'resolved' : 'not-procedure',
    airport: query, airportName: airport.name, procedure, procedures: airport.procedures };
}

type PageMatch = { airport: ProcedureAirport; procedure: ProcedureRecord };
const bookPages = new WeakMap<ProcedureCatalog, Map<string, Map<number, PageMatch[]>>>();

function pageMatches(catalog: ProcedureCatalog, volumeId: string, pageIndex: number): PageMatch[] {
  let books = bookPages.get(catalog);
  if (!books) {
    books = new Map();
    for (const airport of catalog.airports) for (const procedure of airport.procedures) {
      const target = procedure.volumeTarget;
      if (procedure.source.userAction === 'D' || !target || target.pageIndex === null) continue;
      let pages = books.get(target.volumeId);
      if (!pages) books.set(target.volumeId, pages = new Map());
      const matches = pages.get(target.pageIndex);
      if (matches) matches.push({ airport, procedure });
      else pages.set(target.pageIndex, [{ airport, procedure }]);
    }
    bookPages.set(catalog, books);
  }
  return books.get(volumeId)?.get(pageIndex) ?? [];
}

/** Exact published targets only. Never extend a plate's identity over unindexed pages. */
export function resolvePlateNoticeContext(selection: ProcedureSelection, pageIndex: number, catalog?: ProcedureCatalog): PlateNoticeContext {
  const context: PlateNoticeContext = { key: `${selection.document.url}|${pageIndex}`, status: 'unavailable',
    cycle: selection.cycle, effectiveDate: selection.effectiveDate, expirationDate: selection.expirationDate };
  if (selection.document.source === 'chart-supplement') return { ...context, status: 'not-procedure' };
  if (!catalog || !selection.catalog || catalog.cycle !== selection.cycle || catalog.effectiveDate !== selection.effectiveDate ||
      catalog.expirationDate !== selection.expirationDate) return context;
  let matches: readonly PageMatch[] = [];
  if (selection.document.source === 'combined-volume') {
    const volume = catalog.volumes.find(v => bookUrl(v, selection.catalog!.url) === selection.document.url &&
      v.sha256 === selection.document.sha256 && v.pageCount === selection.document.pageCount);
    if (!volume) return context;
    matches = pageMatches(catalog, volume.id, pageIndex);
  } else if (pageIndex === selection.document.pageIndex && !selection.document.namedDestination) {
    const airport = catalog.airports.find(a => a.id === selection.airport.id);
    const procedure = airport?.procedures.find(p => p.id === selection.procedure.id && p.source.userAction !== 'D');
    if (airport && procedure) {
      const original = new URL(procedure.pdfUrl, new URL(catalog.faaPdfBaseUrl, selection.catalog.url));
      original.searchParams.set('v', catalog.generatedAt);
      if (original.href === selection.document.url) matches = [{ airport, procedure }];
    }
  }
  if (matches.length > 1 && matches.every(m => sharedKinds.has(m.procedure.kind))) {
    const choices = matches.map(({ airport, procedure }) => ({
      ...procedureNoticeContext(selection, airport, procedure, `${context.key}|${airport.id}|${procedure.id}`), sharedPage: true,
    }));
    // Opening a catalog entry explicitly selects that airport/section. After
    // paging elsewhere, require a new selection from that page's own entries.
    const selected = pageIndex === selection.document.pageIndex ? choices.find((choice, i) =>
      choice.procedure?.id === selection.procedure.id && matches[i]!.airport.id === selection.airport.id) : undefined;
    return { ...(selected ?? context), key: `${context.key}|selection:${selection.airport.id}:${selection.procedure.id}`, choices, sharedPage: true };
  }
  if (matches.length !== 1) return context;
  return procedureNoticeContext(selection, matches[0]!.airport, matches[0]!.procedure, context.key);
}
