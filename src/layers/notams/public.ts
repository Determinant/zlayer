import type { AirspaceLimit, NotamQuery, NotamSnapshot, NotamRecord, TfrArea, TfrNotice } from '@zlayer/contracts';
import type { LayerStore } from '../../core/layers/store';
import type { MapContextAction } from '../../core/map/selection';

export const notamChartKey = (record: NotamRecord) => `${record.id}:${record.revision}`;

export type NotamQueryState = { snapshot?: NotamSnapshot; loading: boolean; error?: string; retrievedAt?: number };
export type NotamsState = { queries: Readonly<Record<string, NotamQueryState>>; now: number };
/** Current/next published windows, independent of whether a map renderer is mounted. */
export type TfrDisplayArea = Omit<TfrArea, 'windows' | 'textGeometry'> & {
  fromText?: boolean;
  noticeId: string; title: string; type: string; text: string;
  floor: AirspaceLimit | null; ceiling: AirspaceLimit | null;
  timing: { status: 'active' | 'upcoming' | 'unknown'; startsAt: number; endsAt: number | null };
  detailCheckedAt: number | undefined; warning: string | undefined;
};
export type TfrDisplayState = {
  areas: readonly TfrDisplayArea[]; checkedAt: number | undefined;
  loading: boolean; error: string | undefined; stale: boolean; reviewCount: number; unmappedCount?: number;
};
export type NotamMapPreview = {
  update(records: readonly NotamRecord[]): void;
  /** Emphasize one accepted revision; release only this interaction's highlight. */
  highlight(key: string): () => void;
  release(): void;
};
export type NotamsApi = {
  contextActions(point: { x: number; y: number }): MapContextAction[];
  readonly state: LayerStore<NotamsState>;
  /** Temporary geometry/direction cues accepted by the map; empty on clear, failure or teardown. */
  readonly charted: LayerStore<readonly string[]>;
  /** Complete national TFR notices whose boundaries the current map has accepted. */
  readonly chartedTfrs: LayerStore<readonly TfrNotice[]>;
  /** Shared national source and clock; consumers do not acquire another TFR feed. */
  readonly tfrs: LayerStore<TfrDisplayState>;
  /** Each mounted consumer owns a release function; offline demand still updates time labels. */
  retain(query: NotamQuery, online: boolean): () => void;
  /** Visible readers lease temporary map context separately from cached query demand. */
  previewChart(): NotamMapPreview;
  retry(): void;
};
