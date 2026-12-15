import { parentPort } from 'node:worker_threads';
import { createConverter } from './converter';
import { HRRR_FIELDS, IFI_PARAMETERS, WIND_FIELDS, SURFACE_WIND_FIELDS, surfaceWindFrame, type NativeFrame, type SourceRecord } from '../../src/layers/weather-awc/grids/native-source';
import { compressGrid } from '../../src/layers/weather-awc/grids/packed';
import { workerFailure, type ConversionJob, type ConversionRequest, type ConversionResponse } from './worker-protocol';
import type { AwcGridField } from '@zlayer/contracts';
import { GribSourceError, type GribIdentity } from '../../src/layers/weather-awc/grids/grib';
import { prepareWindBlocks } from './wind-blocks';

function fieldIdentity(field: AwcGridField, frame: NativeFrame): Omit<GribIdentity, 'runTime' | 'lead'> {
  if (field in HRRR_FIELDS) {
    const { category, parameter, surface } = HRRR_FIELDS[field as keyof typeof HRRR_FIELDS];
    return { category, parameter, surface };
  }
  if (field in WIND_FIELDS) {
    const { category, parameter } = WIND_FIELDS[field as keyof typeof WIND_FIELDS];
    return surfaceWindFrame(frame) ? { category, parameter, surface: 103, altitude: frame.heightAglM / .3048 }
      : { category, parameter, surface: 100, pressureHpa: frame.pressureHpa! };
  }
  return { category: 19, parameter: IFI_PARAMETERS[field as keyof typeof IFI_PARAMETERS], surface: 102, altitude: frame.altitudeFtMsl! };
}

const converter = createConverter();
const terrain = new Map<string, ReturnType<typeof converter.prepareTerrain>>();
let serial = 0;
const reads = new Map<number, (value: ArrayBuffer) => void>();
class RejectedRecord extends Error {
  constructor(readonly record: SourceRecord, cause: GribSourceError) { super(cause.message); }
}
function decodeRecord<T>(record: SourceRecord, decode: () => T): T {
  try { return decode(); }
  catch (error) {
    if (error instanceof GribSourceError) throw new RejectedRecord(record, error);
    throw error;
  }
}
const read = (record: SourceRecord) => new Promise<ArrayBuffer>(resolve => {
  const id = ++serial; reads.set(id, resolve); parentPort!.postMessage({ type: 'read', id, record } satisfies ConversionResponse);
});
async function convert(job: ConversionJob) {
  converter.reset();
  if (job.kind === 'wind-blocks') return prepareWindBlocks(job.manifest, job.group, index => new Promise(resolve => {
    const id = ++serial; reads.set(id, resolve); parentPort!.postMessage({ type: 'prepared', id, index } satisfies ConversionResponse);
  }));
  const { product, manifest, frame, terrainOnly } = job;
  if (product !== 'clouds') {
    const record = frame.records.terrain, key = JSON.stringify([manifest.grid, record]);
    let prepared = terrain.get(key);
    if (!prepared) {
      const raw = await read(record);
      prepared = decodeRecord(record, () => converter.prepareTerrain(raw, { runTime: manifest.runTime, lead: 0, category: 3, parameter: 5, surface: 1 }, manifest.grid));
      terrain.set(key, prepared);
      while (terrain.size > 2) terrain.delete(terrain.keys().next().value!);
    }
    if (terrainOnly) return compressGrid(prepared.buffer);
    converter.init(manifest); converter.terrain(prepared);
  } else converter.init(manifest);
  const readLevel = async (level: NativeFrame) => {
    const sourceFields = surfaceWindFrame(level) ? SURFACE_WIND_FIELDS : manifest.fields;
    if (surfaceWindFrame(level)) converter.surfaceWind();
    for (let start = 0; start < sourceFields.length; start += 2) {
      const fields = sourceFields.slice(start, start + 2), records = await Promise.all(fields.map(field => read(level.records[field]!)));
      for (const [index, field] of fields.entries()) {
        const identity = fieldIdentity(field, level);
        decodeRecord(level.records[field]!, () => converter.field(field, records[index]!,
          { ...identity, runTime: manifest.runTime, lead: (frame.validTime - manifest.runTime) / 3600000 }));
      }
    }
  };
  await readLevel(frame);
  const { buffer } = converter.finish();
  const result = await compressGrid(buffer);
  converter.reset();
  return result;
}
parentPort!.on('message', (message: ConversionRequest) => {
  if (message.type === 'read') {
    const pending = reads.get(message.id); reads.delete(message.id);
    pending?.(message.body);
    return;
  }
  void convert(message.job).then(body => parentPort!.postMessage({ type: 'done', value: body } satisfies ConversionResponse, [body]),
    error => parentPort!.postMessage(error instanceof RejectedRecord
      ? { type: 'error', error: { code: 'invalid-source', message: error.message, record: error.record } } satisfies ConversionResponse
      : workerFailure(error)));
});
