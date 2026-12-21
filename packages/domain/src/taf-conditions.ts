import type { FlightCategory, TafForecast, TafReport } from '@zlayer/contracts';
import { flightCategoryForConditions, parseVisibility, visibilityForCategory } from './weather.js';
import { clearSkyToken, uncertainCeilingToken, type WeatherToken } from './weather-tokens.js';
import type { TafGroup } from './taf-parser.js';

type Conditions = { ceiling: number | undefined; visibility: number | undefined };
const unknown: Conditions = { ceiling: undefined, visibility: undefined };
const severity: Record<FlightCategory, number> = { VFR: 0, MVFR: 1, IFR: 2, LIFR: 3 };
const temporary = (group: TafGroup) => group.header.kind === 'TEMPO' || group.header.kind === 'PROB';

export type TafPeriod = {
  forecast: TafForecast;
  /** Effective end in UTC seconds, including a transition to a new baseline. */
  until: number;
  temporary: boolean;
  category: FlightCategory | undefined;
};

/** Keep one prevailing timeline for the full bulletin and point inspection.
 * AWC can end the old group at the start of BECMG or extend it through the
 * entire bulletin. Both baselines are possible through the transition. */
export function tafPeriods(report: TafReport, groups: readonly TafGroup[], at?: number): TafPeriod[] | undefined {
  const periods: TafPeriod[] = groups.map((group, index) => {
    const forecast = report.fcsts[index]!;
    return { forecast, until: forecast.timeTo, temporary: temporary(group), category: undefined };
  });
  const prevailing: { period: TafPeriod; conditions: Conditions }[] = [];
  for (const [index, period] of periods.entries()) {
    if (period.temporary) continue;
    const { forecast } = period, group = groups[index]!;
    const prior = prevailing.at(-1);
    if (prior) {
      // Do not bridge a gap or reorder contradictory source groups.
      if (forecast.timeFrom < prior.period.forecast.timeFrom || forecast.timeFrom > prior.period.forecast.timeTo) return;
      prior.period.until = forecast.timeBec ?? forecast.timeFrom;
    }
    const base = group.header.kind === 'BECMG' ? prior?.conditions ?? unknown : unknown;
    const conditions = conditionsFor(forecast, group.tokens, base);
    period.category = categoryFor(conditions);
    prevailing.push({ period, conditions });
  }
  for (const [index, period] of periods.entries()) {
    if (!period.temporary) continue;
    const { forecast } = period;
    // A bulletin summarizes the worst overlapping case. At a selected METAR
    // time only the prevailing conditions possible at that instant apply.
    const applicable = prevailing.filter(({ period: p }) => at === undefined
      ? p.forecast.timeFrom < forecast.timeTo && p.until > forecast.timeFrom
      : p.forecast.timeFrom <= at && at < p.until)
      .map(({ conditions }) => categoryFor(conditionsFor(forecast, groups[index]!.tokens, conditions)));
    if (applicable.length && applicable.every(category => category !== undefined)) {
      period.category = applicable.reduce((worst, category) => severity[category] > severity[worst] ? category : worst);
    }
  }
  return periods;
}

function conditionsFor(forecast: TafForecast, tokens: readonly WeatherToken[], base: Conditions): Conditions {
  const cavok = tokens.some(token => token.value === 'CAVOK');
  let ceiling = base.ceiling;
  if (tokens.some(clearSkyToken)) ceiling = Infinity;
  else if (forecast.vertVis != null) ceiling = forecast.vertVis >= 0 ? forecast.vertVis : undefined;
  else if (forecast.clouds.length) {
    const clouds = forecast.clouds.map(cloud => ({ ...cloud, cover: cloud.cover.trim().toUpperCase() }));
    const ceilings = clouds.filter(cloud => ['BKN', 'OVC', 'VV', 'OVX'].includes(cloud.cover));
    ceiling = ceilings.some(cloud => cloud.base == null || cloud.base < 0) ? undefined
      : ceilings.length ? Math.min(...ceilings.map(cloud => cloud.base!))
      : clouds.every(cloud => ['FEW', 'SCT', 'SKC', 'CLR', 'NSC', 'NCD', 'CAVOK'].includes(cloud.cover)) ? Infinity : undefined;
  }
  if (tokens.some(uncertainCeilingToken)) ceiling = undefined;
  const supplied = forecast.visib;
  const visibility = cavok ? 10_000 / 1609.344
    : supplied == null || supplied === '' ? base.visibility
    : typeof supplied === 'number' ? supplied : tafVisibility(supplied);
  return { ceiling, visibility };
}

function tafVisibility(text: string): number | undefined {
  const value = text.trim().toUpperCase().replace(/\s+/g, ' ');
  return /^[MP]?(?:\d+(?:\.\d+)?|\d+\/\d+|\d+ \d+\/\d+)\+?$/.test(value)
    ? visibilityForCategory(parseVisibility(value), value) : undefined;
}

function categoryFor({ ceiling, visibility }: Conditions): FlightCategory | undefined {
  // Unknown elements must not silently become a reassuring VFR color.
  return ceiling === undefined || visibility === undefined || visibility < 0 ? undefined
    : flightCategoryForConditions(ceiling, visibility);
}
