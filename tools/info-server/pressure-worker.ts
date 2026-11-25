import { parentPort } from 'node:worker_threads';
import { GLOBAL_PRESSURE_MAX_BYTES, GLOBAL_PRESSURE_PROCESSING, isGlobalPressureArtifact, type GlobalPressureArtifact } from '@zlayer/contracts';
import { decodeGlobalPressure, GribSourceError } from '../../src/layers/weather-awc/grids/grib';
import { pressureContours } from './pressure-contours';
import { workerFailure, type WorkerResult } from './worker-protocol';

export type PressureJob = { bytes: ArrayBuffer; runTime: number; leadHours: number; source: GlobalPressureArtifact['source'] };
export function prepareGlobalPressure(job: PressureJob): Uint8Array<ArrayBuffer> {
  const field = decodeGlobalPressure(job.bytes, { runTime: job.runTime, lead: job.leadHours });
  const value: GlobalPressureArtifact = { schemaVersion: 1, processing: GLOBAL_PRESSURE_PROCESSING, model: 'gfs',
    runTime: job.runTime, validTime: job.runTime + job.leadHours * 3600_000, leadHours: job.leadHours, source: job.source,
    lines: pressureContours(field.values, field.width, field.height) };
  return encodeGlobalPressure(value);
}

/** Bound serialization as well as the final artifact. Each line is already
 * position-bounded; encode directly into one capped buffer without building a
 * complete JSON string or retaining a second collection of encoded chunks. */
export function encodeGlobalPressure(value: GlobalPressureArtifact): Uint8Array<ArrayBuffer> {
  if (!isGlobalPressureArtifact(value)) throw new Error('Invalid prepared global pressure');
  const bytes = new Uint8Array(GLOBAL_PRESSURE_MAX_BYTES), encoder = new TextEncoder();
  let offset = 0;
  const write = (text: string) => {
    const { read, written } = encoder.encodeInto(text, bytes.subarray(offset));
    if (read !== text.length) throw new Error('Global pressure geometry exceeds its byte limit');
    offset += written;
  };
  const { lines, ...metadata } = value;
  write(JSON.stringify(metadata).slice(0, -1)); write(',"lines":[');
  for (const [index, line] of lines.entries()) { if (index) write(','); write(JSON.stringify(line)); }
  write(']}');
  return bytes.slice(0, offset);
}
parentPort?.on('message', (job: PressureJob) => {
  try {
    const bytes = prepareGlobalPressure(job);
    parentPort!.postMessage({ type: 'done', value: bytes.buffer } satisfies WorkerResult<ArrayBuffer>, [bytes.buffer]);
  } catch (error) {
    // Only source rejection invalidates raw bytes. Geometry budgets, worker
    // crashes and local encoding failures retain otherwise valid inputs.
    parentPort!.postMessage(workerFailure(error, error instanceof GribSourceError ? [0] : undefined));
  }
});
