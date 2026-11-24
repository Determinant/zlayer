import { parentPort } from 'node:worker_threads';
import { GLOBAL_PRESSURE_MAX_BYTES, GLOBAL_PRESSURE_PROCESSING, isGlobalPressureArtifact, type GlobalPressureArtifact } from '@zlayer/contracts';
import { decodeGlobalPressure } from '../../src/layers/weather-awc/grids/grib';
import { pressureContours } from './pressure-contours';
import { workerFailure, type WorkerResult } from './worker-protocol';

export type PressureJob = { bytes: ArrayBuffer; runTime: number; leadHours: number; source: GlobalPressureArtifact['source'] };
export function prepareGlobalPressure(job: PressureJob): Uint8Array<ArrayBuffer> {
  const field = decodeGlobalPressure(job.bytes, { runTime: job.runTime, lead: job.leadHours });
  const value: GlobalPressureArtifact = { schemaVersion: 1, processing: GLOBAL_PRESSURE_PROCESSING, model: 'gfs',
    runTime: job.runTime, validTime: job.runTime + job.leadHours * 3600_000, leadHours: job.leadHours, source: job.source,
    lines: pressureContours(field.values, field.width, field.height) };
  if (!isGlobalPressureArtifact(value)) throw new Error('Invalid prepared global pressure');
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  if (bytes.length > GLOBAL_PRESSURE_MAX_BYTES) throw new Error('Global pressure geometry exceeds its byte limit');
  return bytes;
}
parentPort?.on('message', (job: PressureJob) => {
  try {
    const bytes = prepareGlobalPressure(job);
    parentPort!.postMessage({ type: 'done', value: bytes.buffer } satisfies WorkerResult<ArrayBuffer>, [bytes.buffer]);
  } catch (error) { parentPort!.postMessage(workerFailure(error)); }
});
