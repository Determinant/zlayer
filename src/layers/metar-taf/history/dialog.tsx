import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { STATION_HISTORY_MS, STATION_HISTORY_GAP_MS, type CollectionWindow, type StationHistory } from '@zlayer/contracts';
import { JsonResponseError } from '../../../core/data/errors';
import { useModalDialog } from '../../../core/ui/use-modal-dialog';
import { TabList, tabPanelProps } from '../../../core/ui/tabs';
import { formatTimestamp } from '../../../core/format/time';
import { loadHistory, savedHistory } from './data';
import { compact, ForecastLog, MetarLog, Trends } from './reports';
import '../../../core/ui/confirmation-dialog.css';
import './history.css';

const tabs = [{ value: 'trends', label: 'Trends' }, { value: 'metar', label: 'METAR log' }, { value: 'taf', label: 'TAF log' }] as const;
type Tab = typeof tabs[number]['value'];
type Product = 'METAR' | 'TAF';

export function HistoryLink({ station, product }: { station: string; product: Product }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={`${compact} ui-button--quiet wx-history-link`} aria-haspopup="dialog"
      aria-label={`${product} history for ${station}`} onClick={() => setOpen(true)}>
      <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 4v5h5M2.5 9a7.5 7.5 0 1 1 1.9 6.3M10 5.8V10l3 2"/>
      </svg>24h
    </button>
    {open && <HistoryDialog station={station} product={product} close={() => setOpen(false)}/>}
  </>;
}

function coverage(windows: CollectionWindow[], at: number) {
  const first = windows[0], last = windows.at(-1);
  if (!first || !last) return 'No archive coverage';
  const notes = [];
  if (first.start > at - STATION_HISTORY_MS + STATION_HISTORY_GAP_MS) notes.push(`Collecting since ${formatTimestamp(first.start)}`);
  if (windows.length > 1) notes.push('Collection gaps');
  if (at - last.end > STATION_HISTORY_GAP_MS) notes.push(`Last collection ${formatTimestamp(last.end)}`);
  return notes.join(' · ');
}

function HistoryDialog({ station, product, close }: { station: string; product: Product; close(): void }) {
  const id = useId(), focus = useRef<HTMLButtonElement>(null), dialog = useModalDialog(true, focus);
  const [tab, setTab] = useState<Tab>(product === 'TAF' ? 'taf' : 'trends');
  const [history, setHistory] = useState<StationHistory | undefined>(() => savedHistory(station));
  const [status, setStatus] = useState<'loading' | 'offline' | 'failed' | 'unavailable' | 'ready'>('loading');
  const [revision, refresh] = useState(0);
  const [selected, setSelected] = useState<ObservationKey>();
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const retry = () => refresh(i => i + 1);
    window.addEventListener('online', retry); window.addEventListener('offline', retry);
    let timer: ReturnType<typeof setTimeout> | undefined, polls = 0;
    async function read() {
      try {
        const value = await loadHistory(station, controller.signal);
        if (controller.signal.aborted) return;
        setHistory(value);
        setStatus('ready');
        if (value.filling?.length) {
          if (++polls <= 26) timer = setTimeout(read, 2000);
          else setStatus('failed');
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setHistory(current => savedHistory(station) ?? current);
        setStatus(cause instanceof JsonResponseError && cause.status === 404 ? 'unavailable' : 'failed');
      }
    }
    if (!navigator.onLine) {
      setHistory(current => savedHistory(station) ?? current);
      setStatus('offline');
    }
    else { setStatus('loading'); void read(); }
    return () => {
      clearTimeout(timer); controller.abort();
      window.removeEventListener('online', retry); window.removeEventListener('offline', retry);
    };
  }, [revision, station]);
  const rows = history?.observations ?? [];
  const match = selected && rows.findIndex(row => row.observedAt === selected.observedAt && row.receivedAt === selected.receivedAt && row.raw === selected.raw);
  const index = match !== undefined && match >= 0 ? match : rows.length - 1;
  const select = (i: number) => setSelected(rows[i]);
  const changeTab = (t: Tab) => { setTab(t); if (scroll.current) scroll.current.scrollTop = 0; };
  const kind = tab === 'taf' ? 'taf' : 'metar';
  const imported = history?.backfill?.[kind], filling = status === 'ready' && history?.filling?.includes(kind);
  const note = filling ? `Loading ${kind.toUpperCase()} from AWC…`
    : imported?.status === 'failed' ? 'AWC history unavailable'
    : imported?.status === 'partial' ? 'Partial AWC history'
    : imported ? `AWC history checked ${formatTimestamp(imported.checkedAt)}`
    : history && coverage(tab === 'taf' ? history.tafCoverage : history.metarCoverage, history.asOf);
  const empty = kind === 'taf' ? !history?.forecasts.length : !rows.length;
  return createPortal(<dialog ref={dialog} className="confirmation-dialog wx-dialog" aria-labelledby={id}
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
    <div className="wx-heading"><h2 id={id}>{station} · 24h history</h2>
      <div><button type="button" className={`${compact} ui-button--quiet`} onClick={() => refresh(i => i + 1)}
        disabled={status === 'loading' || status === 'offline'}>Refresh</button>
        <button type="button" ref={focus} className={compact} onClick={close}>Close</button></div>
    </div>
    <div role="status" className="wx-status ui-meta">
      {status === 'loading' ? 'Loading… ' : status === 'offline' ? 'Offline · ' : status === 'unavailable' ? 'History endpoint unavailable (404) · ' : status === 'failed' ? 'Refresh failed · ' : ''}
      {history ? `${status === 'ready' ? 'Window ending' : 'Saved'} ${formatTimestamp(history.asOf)}`
        : status !== 'loading' && `No saved history for ${station}.`}
      {note && <span> · {note}</span>}
    </div>
    <TabList id={id} tabs={tabs} value={tab} onChange={changeTab} label="Station weather history" size="compact"/>
    <div className="wx-body panel-scroll" ref={scroll}>
      {tabs.map(t => <section key={t.value} {...tabPanelProps(id, t.value, tab)}>
        {tab === t.value && history && (empty && (filling || imported?.status === 'failed')
          ? <div className="wx-empty">{filling ? 'Retrieving reports…' : 'Unable to retrieve reports. Try again later.'}</div>
          : tab === 'trends' ? <Trends index={index} select={select} history={history} loadingForecasts={status === 'ready' && !!history.filling?.includes('taf')}/>
          : tab === 'taf' ? <ForecastLog forecasts={history.forecasts}/>
          : <MetarLog rows={rows} index={index} inspect={i => { select(i); changeTab('trends'); }}/>)}
      </section>)}
    </div>
  </dialog>, document.body);
}
type ObservationKey = { observedAt: number; receivedAt: number; raw: string };
