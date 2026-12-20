import { pluginStorage } from './storage';
import { isIsoDate, isNonEmptyString, isNonNegativeInteger, isProcedureKind, isRecord, isProcedureResourceRecord, isSha256 } from '@zlayer/contracts';
import type { ProcedureSelection } from './data';

export function isProcedureSelection(value: unknown): value is ProcedureSelection | null {
  if (value === null) return true;
  if (!isRecord(value) || !isRecord(value.airport) || !isRecord(value.procedure) || !isRecord(value.document)) return false;
  const document = value.document;
  return isNonEmptyString(value.airport.id) && isNonEmptyString(value.procedure.id) && isNonEmptyString(value.procedure.name)
    && (value.procedure.kind === undefined || isProcedureKind(value.procedure.kind))
    && (value.catalog === undefined || isProcedureResourceRecord(value.catalog))
    && isNonEmptyString(value.cycle) && isIsoDate(value.effectiveDate) && isIsoDate(value.expirationDate)
    && value.effectiveDate < value.expirationDate
    && [document.url, document.nativeUrl].every(url => typeof url === 'string' && /^https?:\/\//.test(url))
    && isNonNegativeInteger(document.pageIndex)
    && (document.source === 'combined-volume' || document.source === 'faa-individual' || document.source === 'chart-supplement')
    && (document.pageCount === undefined || typeof document.pageCount === 'number' && document.pageIndex < document.pageCount)
    && (document.namedDestination === undefined || typeof document.namedDestination === 'string')
    && (document.sha256 === undefined || isSha256(document.sha256))
    && [document.pageCount, document.byteLength].every(number => number === undefined ||
      (typeof number === 'number' && Number.isSafeInteger(number) && number > 0));
}

export function plateViewKey(selection: ProcedureSelection): string {
  return `plate-view:${JSON.stringify([selection.document.url, selection.procedure.id, selection.document.pageIndex])}`;
}

export function isMapPlateSelection(value: unknown): value is ProcedureSelection | null {
  return isProcedureSelection(value) && (value === null || value.procedure.kind === 'approach');
}

export const plateSelectionRecord = pluginStorage.ui('plate-selection', null, isProcedureSelection);
export const mappedPlateRecord = pluginStorage.ui('plate-on-map', null, isMapPlateSelection);
