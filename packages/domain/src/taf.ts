import type { FlightCategory, TafForecast, TafReport } from '@zlayer/contracts';
import { parseTafGroups, type TafGroupHeader } from './taf-parser.js';
import { tafPeriods, type TafPeriod } from './taf-conditions.js';

export type TafLine = {
  text: string;
  category: FlightCategory | undefined;
  period?: TafPeriod;
  fm?: { token: string; time: string };
};

/** AWC's XML cache may interleave or reverse decoded periods. Only publish
 * them if the coded groups uniquely determine their order. */
export function orderTafForecasts(report: TafReport): TafForecast[] {
  const parsed = parseTafGroups(report.rawTAF);
  const groups = parsed.groups.filter(group => group.header.kind !== 'remarks');
  if (!parsed.complete || parsed.unavailable || groups.length !== report.fcsts.length) return [];
  const remaining = new Set(report.fcsts);
  const ordered: TafForecast[] = [];
  for (const [index, group] of groups.entries()) {
    const matches = [...remaining].filter(forecast => matchesForecast(group.header, forecast, index));
    if (matches.length !== 1) return [];
    remaining.delete(matches[0]!);
    ordered.push(matches[0]!);
  }
  return ordered;
}

/** Without a time, preserve bulletin order and remarks. With a UTC time in
 * milliseconds, put active prevailing lines before conditional alternatives. */
export function tafReportLines(report: TafReport, atMs?: number): TafLine[] {
  const parsed = parseTafGroups(report.rawTAF);
  const lines: TafLine[] = parsed.groups.map(group => ({
    text: report.rawTAF.slice(group.start, group.end).trim(), category: undefined,
  }));
  const groups = parsed.groups.filter(group => group.header.kind !== 'remarks');
  const initial = groups[0]?.header;
  // A decoding mismatch must never attach another period's category to raw text.
  const aligned = parsed.complete && !parsed.unavailable && groups.length === report.fcsts.length &&
    initial?.kind === 'initial' && initial.from !== undefined && initial.to !== undefined &&
    matchesTime(initial.from, report.validTimeFrom) && matchesTime(initial.to, report.validTimeTo) &&
    report.fcsts[0]?.timeFrom === report.validTimeFrom &&
    report.fcsts.every(forecast => forecast.timeFrom >= report.validTimeFrom && forecast.timeTo <= report.validTimeTo &&
      (forecast.timeBec == null || forecast.timeBec >= forecast.timeFrom && forecast.timeBec <= forecast.timeTo)) &&
    groups.every((group, index) => matchesForecast(group.header, report.fcsts[index]!, index));
  if (!aligned) return lines;
  const at = atMs === undefined ? undefined : atMs / 1000;
  const periods = tafPeriods(report, groups, at);
  if (!periods) return lines;
  for (const [index, group] of groups.entries()) {
    const line = lines[index]!;
    line.period = periods[index]!;
    line.category = line.period.category;
    if (group.header.kind === 'FM') {
      const { start, end } = group.header.source;
      line.fm = { token: report.rawTAF.slice(start, end), time: new Date(report.fcsts[index]!.timeFrom * 1000).toISOString() };
    }
  }
  if (at === undefined) return lines;
  const active = lines.filter(({ period }) => period && period.forecast.timeFrom <= at && at < period.until);
  if (!active.some(line => !line.period!.temporary)) return [];
  return active.sort((a, b) => Number(a.period!.temporary) - Number(b.period!.temporary));
}

function matchesForecast(header: TafGroupHeader, forecast: TafForecast, index: number): boolean {
  const change = forecast.fcstChange?.trim().toUpperCase() ?? '';
  const decodedKind = change === 'INTER' ? 'TEMPO' : change;
  if (header.kind !== 'BECMG' && forecast.timeBec != null) return false;
  if (index === 0) return header.kind === 'initial' && !decodedKind && !forecast.probability;
  switch (header.kind) {
    case 'FM':
      return decodedKind === 'FM' && !forecast.probability && matchesTime(header.from, forecast.timeFrom);
    case 'BECMG': case 'TEMPO': case 'PROB': {
      if ((header.probability ?? 0) !== (forecast.probability ?? 0)) return false;
      // AWC maps INTER to TEMPO; combined probability groups may use either
      // conditional kind. Probability and both time bounds still have to match.
      if (header.probability ? !['PROB', 'TEMPO'].includes(decodedKind) : header.kind !== decodedKind) return false;
      const end = header.kind === 'BECMG' ? forecast.timeBec : forecast.timeTo;
      return end != null && matchesTime(header.from, forecast.timeFrom) && matchesTime(header.to, end);
    }
    default: return false;
  }
}

/** Compare against the decoded UTC date, including DD24 at month/year end. */
function matchesTime(token: string, epochSeconds: number): boolean {
  const day = Number(token.slice(0, 2)), hour = Number(token.slice(2, 4));
  const minute = token.length === 6 ? Number(token.slice(4, 6)) : 0;
  if (day < 1 || day > 31 || hour > 24 || minute > 59 || hour === 24 && minute !== 0) return false;
  const date = new Date((epochSeconds - (hour === 24 ? 86400 : 0)) * 1000);
  return date.getUTCDate() === day && date.getUTCHours() === hour % 24 && date.getUTCMinutes() === minute;
}
