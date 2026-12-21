import { parentPort } from 'node:worker_threads';
import { readReportCache, type ReportJob } from './report-source';
import { workerFailure, type WorkerResult } from './worker-protocol';

parentPort!.once('message', (job: ReportJob) => {
  try {
    parentPort!.postMessage({ type: 'done', value: readReportCache(job) } satisfies WorkerResult<Map<string, string>>);
  } catch (error) { parentPort!.postMessage(workerFailure(error)); }
});
