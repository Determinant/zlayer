import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { STATION_HISTORY_MS, type Observation, type StationHistory } from '@zlayer/contracts';
import { ceiling, clock, nearestObservation, pressure, round, speed, visibility, windFrom } from './data';

type Key = 'speedKt' | 'gustKt' | 'altimeterInHg' | 'tempC' | 'dewpointC' | 'spreadC' | 'ceilingFt' | 'visibilitySm';
type Lane = { name: string; unit: string; keys: Key[]; value(o: Observation): string; zero?: boolean };
const lanes: Lane[] = [
  { name: 'Wind from', unit: '°T', keys: [], value: windFrom },
  { name: 'Wind / gust', unit: 'kt', keys: ['speedKt', 'gustKt'], value: speed, zero: true },
  { name: 'Altimeter', unit: 'inHg', keys: ['altimeterInHg'], value: pressure },
  { name: 'Temp / dew', unit: '°C', keys: ['tempC', 'dewpointC'], value: o => `${round(o.tempC)} / ${round(o.dewpointC)}` },
  { name: 'Spread', unit: '°C', keys: ['spreadC'], value: o => round(o.spreadC), zero: true },
  { name: 'Ceiling', unit: 'ft AGL', keys: ['ceilingFt'], value: ceiling, zero: true },
  { name: 'Visibility', unit: 'SM', keys: ['visibilitySm'], value: visibility, zero: true },
];

function geometry(history: StationHistory, width: number) {
  const rows = history.observations, start = history.asOf - STATION_HISTORY_MS;
  const left = 10, right = width - (width >= 310 ? 48 : 10), x = (at: number) => left + (at - start) / STATION_HISTORY_MS * (right - left);
  const filledThrough = history.backfill?.metar?.status === 'ready' ? history.backfill.metar.checkedAt : 0;
  const gaps = history.metarCoverage.slice(1).map((w, i) => ({
    start: Math.max(filledThrough, history.metarCoverage[i]!.end), end: w.start,
  })).filter(gap => gap.start < gap.end);
  // A correction replaces the earlier point on the curve. Both editions
  // remain individually selectable by time step and in the log.
  const points = rows.filter((o, i) => rows[i + 1]?.observedAt !== o.observedAt);
  const height = 54;
  const arrows: Observation[] = [];
  for (const o of points.slice().reverse()) {
    const newer = arrows.at(-1);
    if (!newer || x(newer.observedAt) - x(o.observedAt) >= 23) arrows.push(o);
  }
  const parts = lanes.map(({ keys, zero }) => {
    const values = rows.flatMap(o => keys.flatMap(key => o[key] === null ? [] : [o[key]]));
    const min = values.length ? Math.min(...values) : 0, max = values.length ? Math.max(...values) : 0;
    const padding = min === max ? (keys[0] === 'altimeterInHg' ? 0.01 : 1) : 0;
    const low = zero ? Math.min(0, min) : min - padding;
    const high = zero ? Math.max(max, low === max ? low + 1 : 0) : max + padding;
    const y = (v: number) => height - 8 - (v - low) / (high - low) * (height - 16);
    const lines = keys.map((key, k) => {
      let path = '', prev: number | undefined;
      const dots = points.map(o => {
        const v = o[key];
        if (v === null) { prev = undefined; return null; }
        const at = o.observedAt;
        const join = prev !== undefined && at - prev <= 90 * 60_000 &&
          !gaps.some(g => g.start < at && g.end > prev!);
        path += `${join ? 'L' : 'M'}${x(at)} ${y(v)}`;
        prev = at;
        return <circle key={at} cx={x(at)} cy={y(v)} r="2" fill="currentColor"/>;
      });
      return <g key={key} className={k ? 'wx-secondary' : 'wx-primary'}>
        <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray={k ? '4 3' : undefined}/>{dots}
      </g>;
    });
    return { y, lines, low, high, limits: !!values.length && low !== high && width >= 310 };
  });
  return { x, height, parts, start, left, right, gaps, arrows };
}

function WindArrow({ o, x, active = false }: { o: Observation; x: number; active?: boolean }) {
  return <g transform={`translate(${x} 27)`} className={active ? 'wx-primary' : ''}>
    {o.speedKt === 0 ? <circle r="3.5" fill="none" stroke="currentColor"/> :
      typeof o.direction === 'number' && o.direction > 0 ?
        <path d="M0 9V-9M-4 -4L0 -9L4 -4" transform={`rotate(${o.direction})`} stroke="currentColor" strokeWidth="1.7" fill="none"/> :
        <text textAnchor="middle" y="4">{o.direction === 'VRB' ? 'V' : '–'}</text>}
  </g>;
}

export function WeatherChart({ history, index, select }: { history: StationHistory; index: number; select(i: number): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(500);
  useLayoutEffect(() => {
    const element = ref.current!;
    const measure = () => setWidth(Math.max(48, element.clientWidth));
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(element); return () => observer.disconnect();
  }, []);
  const { x, height, parts, start, left, right, gaps, arrows } = useMemo(() => geometry(history, width), [history, width]);
  const rows = history.observations, selected = rows[index]!, at = selected.observedAt;
  const inspect = (px: number) => {
    const box = ref.current!.getBoundingClientRect();
    const ratio = ((px - box.left) / box.width * width - left) / (right - left);
    select(nearestObservation(rows, start + Math.min(1, Math.max(0, ratio)) * STATION_HISTORY_MS));
  };
  const total = lanes.length * height, ticks = width >= 480 ? 6 : width >= 300 ? 4 : width < 155 ? 1 : 2;
  const positions = Array.from({ length: ticks + 1 }, (_, i) => start + i / ticks * STATION_HISTORY_MS);
  return <div className="wx-chart">
    <div className="wx-labels">{lanes.map(l => <div key={l.name} style={{ height }}>
      <span>{l.name} <small>{l.unit}</small></span><strong>{l.value(selected)}</strong>
    </div>)}</div>
    <div className="wx-plot" ref={ref} role="slider" tabIndex={0} aria-label="Inspect observation"
      aria-valuemin={1} aria-valuemax={rows.length} aria-valuenow={index + 1}
      aria-valuetext={`${clock(at)} · ${lanes.map(l => l.name + ' ' + l.value(selected) + ' ' + l.unit).join(', ')}`}
      onKeyDown={event => {
        const next = ({ ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, ArrowDown: index - 1,
          Home: 0, End: rows.length - 1 } as Record<string, number>)[event.key];
        if (next !== undefined) { event.preventDefault(); select(Math.max(0, Math.min(rows.length - 1, next))); }
      }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId); inspect(event.clientX);
      }}
      onPointerMove={event => {
        if (event.isPrimary && (event.pointerType === 'mouse' || event.currentTarget.hasPointerCapture(event.pointerId))) inspect(event.clientX);
      }}>
      <svg width="100%" height={total + 23} viewBox={`0 0 ${width} ${total + 23}`} aria-hidden="true">
        {positions.map((t, i) => <g key={t}>
          <line x1={x(t)} y1="0" x2={x(t)} y2={total} className="wx-grid"/>
          <text x={x(t)} y={total + 16} textAnchor={!i ? 'start' : i === ticks ? 'end' : 'middle'}>{clock(t).slice(0,5)}</text>
        </g>)}
        {gaps.map(g => <rect key={g.start} x={x(g.start)} y="0" width={x(g.end) - x(g.start)} height={total} className="wx-gap"/>)}
        {arrows.filter(o => Math.abs(x(o.observedAt) - x(at)) >= 21).map(o =>
          <WindArrow key={o.observedAt} o={o} x={x(o.observedAt)}/>)}
        <WindArrow o={selected} x={x(at)} active/>
        {parts.map(({ lines, limits, low, high, y }, i) => <g key={i} transform={`translate(0 ${i * height})`}>
          <line x1="0" y1={height} x2={width} y2={height} className="wx-grid"/>
          {lines}
          {limits && <g textAnchor="end">
            <text x={width - 2} y={12}>{round(high, 2)}</text>
            <text x={width - 2} y={height - 5}>{round(low, 2)}</text>
          </g>}
          {lanes[i]!.keys.map((key, k) => selected[key] !== null &&
            <circle key={key} cx={x(at)} cy={y(selected[key])} r="4.5" className={k ? 'wx-secondary' : 'wx-primary'}
              fill="currentColor" stroke="var(--surface-dialog)" strokeWidth="1.5"/>)}
        </g>)}
        <line x1={x(at)} y1="0" x2={x(at)} y2={total} className="wx-guide"/>
      </svg>
    </div>
  </div>;
}
