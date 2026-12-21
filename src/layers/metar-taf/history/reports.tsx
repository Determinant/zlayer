import { useState, type ReactNode } from 'react';
import { tafReportLines } from '@zlayer/domain';
import type { ForecastEdition, Observation, StationHistory, TafReport } from '@zlayer/contracts';
import { formatTimestamp, formatTimestampRange } from '../../../core/format/time';
import { availableForecasts, ceiling, clock, forecastAvailability, forecastType, pressure, reportType, round, speed, visibility, windFrom } from './data';
import { WeatherChart } from './chart';

export const compact = 'ui-button ui-button--compact';

function Stepper({ label, index, count, select, children }: {
  label: string; index: number; count: number; select(i: number): void; children: ReactNode;
}) {
  return <div className="wx-steps">
    <button type="button" className={compact} aria-label={`Previous ${label}`} disabled={!index} onClick={() => select(index - 1)}>‹ Prev</button>
    <div>{children}</div>
    <button type="button" className={compact} aria-label={`Next ${label}`} disabled={index >= count - 1} onClick={() => select(index + 1)}>Next ›</button>
  </div>;
}

/** Retain the original coded groups. Display each applicable conditional
 * group alongside its prevailing group, without flattening the alternatives. */
function Periods({ report, at }: { report: TafReport; at?: number }) {
  const lines = tafReportLines(report, at);
  // Unknown category and failed alignment are different. A neutral but
  // matched period can still supply a useful wind or visibility.
  if (!lines[0]?.period) return <>
    {at !== undefined && <div className="ui-meta">Full TAF · No decoded period match</div>}
    <code className="wx-raw">{report.rawTAF}</code>
  </>;
  return <ol className="taf-lines">{lines.map((line, i) => {
    const f = line.period?.forecast;
    return <li key={i} data-flight-category={line.category ?? 'unknown'}>
      <span className="taf-category">{line.category ?? 'N/A'}</span><code>{line.text}</code>
      {f && <span className="wx-period wx-fields">
        {f.wspd != null && <span>Wind {f.wdir === 'VRB' ? 'VRB' : f.wdir ? `${f.wdir}°T` : ''} {f.wspd}{f.wgst != null && ` G${f.wgst}`} kt</span>}
        {f.visib != null && <span>Vis {f.visib} SM</span>}
        {f.vertVis != null && <span>VV {f.vertVis} ft</span>}
        {f.clouds.map((cloud, j) => <span key={j}>{cloud.cover}{cloud.base != null && ` ${cloud.base} ft`}</span>)}
      </span>}
      {line.period && f && <span className="wx-period">{formatTimestampRange(f.timeFrom * 1000, line.period.until * 1000)}
        {f.timeBec != null && ` · Becoming by ${clock(f.timeBec * 1000)}`}</span>}
    </li>;
  })}</ol>;
}

function EditionSelect({ editions, index, select, label }: {
  editions: ForecastEdition[]; index: number; select(i: number): void; label: string;
}) {
  return <label className="wx-editions">{label}
    <select className="ui-input ui-input--compact" value={index} onChange={e => select(Number(e.target.value))}>
      {editions.map((edition, i) => {
        const issued = edition.report.issueTime;
        const sameTime = editions[i - 1]?.report.issueTime === issued || editions[i + 1]?.report.issueTime === issued;
        return <option key={i} value={i}>{formatTimestamp(issued)} · {forecastType(edition)}
          {sameTime && ' · ' + clock(edition.receivedAt)}</option>;
      })}
    </select>
  </label>;
}

export function ForecastLog({ forecasts }: { forecasts: ForecastEdition[] }) {
  const [chosen, choose] = useState<ForecastEdition>();
  const found = chosen && forecasts.findIndex(f => f.receivedAt === chosen.receivedAt && f.report.rawTAF === chosen.report.rawTAF &&
    f.report.revisionType === chosen.report.revisionType);
  const index = found !== undefined && found >= 0 ? found : forecasts.length - 1;
  const select = (i: number) => choose(forecasts[i]);
  const edition = forecasts[index];
  if (!edition) return <div className="wx-empty">No TAF versions collected for this window.</div>;
  const { report, receivedAt } = edition;
  return <div className="wx-forecast">
    <Stepper label="TAF version" index={index} count={forecasts.length} select={select}>
      <b>Version {index + 1} of {forecasts.length}</b>
    </Stepper>
    <EditionSelect editions={forecasts} index={index} select={select} label="Issued"/>
    <div className="ui-meta">{edition.backfilled ? 'Retrieved' : 'Received'} {formatTimestamp(receivedAt)} · Valid {formatTimestampRange(report.validTimeFrom * 1000, report.validTimeTo * 1000)}</div>
    <Periods report={report}/>
  </div>;
}

function ForecastAt({ forecasts, at, loading }: { forecasts: ForecastEdition[]; at: number; loading: boolean }) {
  const [index, select] = useState(0);
  const editions = availableForecasts(forecasts, at), selected = editions[index];
  if (!selected) return <div className="ui-meta wx-no-forecast">{loading ? 'Loading TAF history…' : `No matching TAF on file by ${clock(at)}.`}</div>;
  return <div className="wx-forecast">
    <EditionSelect editions={editions} index={index} select={select} label={`TAF as of ${clock(at)}`}/>
    <div className="ui-meta">{forecastAvailability(selected) < selected.receivedAt ? 'In AWC' : 'Received'} {formatTimestamp(forecastAvailability(selected))}{index > 0 && ' · Earlier version'}</div>
    <Periods report={selected.report} at={at}/>
  </div>;
}

export function Trends({ history, index, select, loadingForecasts }: { history: StationHistory; loadingForecasts: boolean; index: number; select(i: number): void }) {
  const rows = history.observations, o = rows[index];
  if (!o) return <div className="wx-empty">No observations collected for this window.</div>;
  return <>
    <Stepper label="observation" index={index} count={rows.length} select={select}>
      <div aria-live="polite"><b>{formatTimestamp(o.observedAt)}</b> · {reportType(o)} <b data-flight-category={o.category}>{o.category ?? 'N/A'}</b></div>
    </Stepper>
    <WeatherChart history={history} index={index} select={select}/>
    <div className="wx-legend ui-meta">
      <span>UTC · Arrows point toward wind source</span>
      <span>V variable · ○ calm</span><span className="wx-secondary">┄ Gust / dew point</span>
    </div>
    <code className="wx-raw">{o.raw}</code>
    <ForecastAt key={`${history.asOf}-${o.observedAt}`} forecasts={history.forecasts} at={o.observedAt} loading={loadingForecasts}/>
  </>;
}

export function MetarLog({ rows, index, inspect }: { rows: Observation[]; index: number; inspect(i: number): void }) {
  if (!rows.length) return <div className="wx-empty">No observations collected for this window.</div>;
  return <div className="wx-table panel-scroll">
    <table className="ui-data-table" aria-label="METAR history">
      <thead><tr><th>UTC</th><th>Cat.</th><th>Wind °T / kt</th><th>inHg</th><th>T / Td °C</th><th>Δ °C</th><th>CIG ft</th><th>Vis SM</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} data-selected={i === index || undefined}>
        <td><button type="button" className={`${compact} ui-button--quiet`}
          aria-label={`Inspect ${reportType(r)} ${formatTimestamp(r.observedAt)}, received ${formatTimestamp(r.receivedAt)}`}
          onClick={() => inspect(i)}>{clock(r.observedAt)}{reportType(r) !== 'METAR' && ` · ${reportType(r)}`}</button></td>
        <td data-flight-category={r.category}>{r.category ?? 'N/A'}</td>
        <td>{windFrom(r)} {speed(r)}</td><td>{pressure(r)}</td><td>{round(r.tempC)} / {round(r.dewpointC)}</td>
        <td>{round(r.spreadC)}</td><td>{ceiling(r)}</td><td>{visibility(r)}</td>
      </tr>).reverse()}</tbody>
    </table>
  </div>;
}
