import { isAwcAdvisorySnapshot, isRecord, type AwcAdvisoryIssue, type AwcAdvisoryProduct, type AwcAdvisorySnapshot } from '@zlayer/contracts';
import type { WeatherCache } from './cache';
import { FORECAST_HOURS, legacyAdvisories } from '../../src/layers/weather-awc/source';
import { formatTimestamp } from '../../src/core/format/time';
import { digest } from './upstream';
import { WeatherSourceError, WeatherPreparationError } from './source-error';
import { SourceDiagnostics, sourceFailureCode } from './diagnostics';
import { gairmetSourceCrossing } from './gairmet';
import { advisoryRefreshAge, GAIRMET_SOURCE, resourceFor } from './weather-resources';
import type { Payload } from './upstream';

const products: AwcAdvisoryProduct[] = ['gairmet', 'sigmet', 'cwa'];
/** Derive diagnostics from the committed publication, including after restart.
 * Bound examples and omit raw bulletins; the artifact retains complete evidence. */
function interpretIssue(snapshot: AwcAdvisorySnapshot, issue: AwcAdvisoryIssue) {
  const sample = { issuer: issue.issuer.slice(0, 80), identifier: issue.identifier.slice(0, 80),
    reason: issue.reason, rule: issue.geometryError, ...(issue.detail ? { detail: issue.detail } : {}) };
  if (issue.sourceFeatureTruncated) return sample;
  let feature: unknown;
  try { feature = JSON.parse(issue.sourceFeature); } catch { return sample; }
  if (!isRecord(feature) || !isRecord(feature.properties)) return sample;
  const p = feature.properties;
  if (issue.reason === 'invalid-feature' && typeof p.adaptationError === 'string') sample.rule = p.adaptationError.slice(0, 300);
  // A tag can identify several hazards and leads in the same publication.
  if (snapshot.product !== 'gairmet' || snapshot.source !== GAIRMET_SOURCE || issue.reason !== 'invalid-geometry' ||
    p.product !== issue.issuer || p.tag !== issue.identifier || typeof p.hazard !== 'string' || !p.hazard.trim() ||
    typeof p.validTime !== 'string') return sample;
  const forecastHour = FORECAST_HOURS.find(hour => hour === p.forecast), validFrom = Date.parse(p.validTime);
  const cycles = snapshot.cycleTimes ?? snapshot.frameTimes.slice(0, 1);
  if (forecastHour === undefined || !cycles.includes(validFrom - forecastHour * 3_600_000)) return sample;
  return { ...sample, hazard: p.hazard.slice(0, 80), forecastHour, validFrom,
    crossingEdges: gairmetSourceCrossing(issue, feature) };
}
function interpretation(snapshot: AwcAdvisorySnapshot) {
  const classification = { metadata: 0, bulletin: 0, unspecified: 0, legacy: 0, unsupportedBulletins: 0, sourceDurationAnomalies: 0 };
  for (const advisory of snapshot.advisories) {
    classification[advisory.classification?.basis ?? 'legacy']++;
    if (advisory.classification?.bulletin === 'unsupported') classification.unsupportedBulletins++;
    if (advisory.classification?.sourceDurationMs !== undefined) classification.sourceDurationAnomalies++;
  }
  const issueReasons: Record<string, number> = {}, issueDetails: Record<string, number> = {};
  const issueSamples: ReturnType<typeof interpretIssue>[] = [];
  let sourceCrossings = 0;
  for (const issue of snapshot.issues ?? []) {
    issueReasons[issue.reason] = (issueReasons[issue.reason] ?? 0) + 1;
    if (issue.detail) issueDetails[issue.detail] = (issueDetails[issue.detail] ?? 0) + 1;
    // Inspect every possible crossing, including those beyond the sample limit.
    if (issueSamples.length < 5 || snapshot.product === 'gairmet' && issue.reason === 'invalid-geometry') {
      const result = interpretIssue(snapshot, issue);
      if ('crossingEdges' in result && result.crossingEdges) sourceCrossings++;
      if (issueSamples.length < 5) issueSamples.push(result);
    }
  }
  return { acceptedRecords: snapshot.advisories.length, classification, issueReasons, issueDetails, issueSamples,
    ...(snapshot.product === 'gairmet' ? { sourceCrossings } : {}) };
}
function issueSummary(count: number, { acceptedRecords, issueSamples: samples }: ReturnType<typeof interpretation>, now: number) {
  const first = samples[0];
  if (!first) return null;
  if (!samples.some(sample => 'forecastHour' in sample))
    return `${count} unresolved; example ${first.issuer} ${first.identifier}: ${first.rule ?? first.detail ?? first.reason}`.slice(0, 300);
  const examples = samples.map(sample => {
    const name = `${sample.issuer} ${sample.identifier}`;
    const rule = sample.rule ?? sample.detail ?? sample.reason;
    if (!('forecastHour' in sample)) return { name, rule };
    return { name: `${name} ${sample.hazard} +${sample.forecastHour}h (${formatTimestamp(sample.validFrom, { now })})`,
      rule: sample.crossingEdges ? `AWC boundary crosses itself at edges ${sample.crossingEdges.join(' and ')}` : rule };
  });
  const common = examples.length === count && examples.every(e => e.rule === examples[0]!.rule);
  const details = common ? [examples[0]!.rule, ...examples.map(e => e.name)] : examples.map(e => `${e.name} · ${e.rule}`);
  const summary = [`${acceptedRecords} published`, `${count} unresolved`, ...details].join(' · ');
  return samples.length < count || summary.length > 300 ? summary.slice(0, 299) + '…' : summary;
}
/** Advisory acquisition has the same explicit lifetime as other background
 * products. HTTP cache misses still share the cache's existing source request. */
export function createAdvisoryWarming(cache: WeatherCache, signal: AbortSignal,
  options: { now?: () => number; log?: (message: string) => void } = {}) {
  const now = options.now ?? Date.now;
  let clock = now();
  const failures = new SourceDiagnostics(products.length, now, message => options.log?.(`Advisory ${message}`));
  const states = new Map(products.map(product => [product, { publication: undefined as Pick<Payload, 'checkedAt' | 'sha256'> | undefined,
    interpretation: null as ReturnType<typeof interpretation> | null,
    evidenceId: null as string | null, nextAttemptAt: 0, unresolvedRecords: 0, invalid: false, legacySource: false, task: undefined as Promise<void> | undefined }]));
  const resource = (product: AwcAdvisoryProduct) => resourceFor(`/api/weather/advisories/${product === 'gairmet' ? 'gairmet-v3' : product}.json`);
  // These are published products, not disposable raw inputs. Protect their one
  // committed file from capacity/expiry sweeps until replacement or shutdown.
  // HTTP still applies the product age limit, including for legacy 60-second files.
  cache.retain([...products.map(product => resource(product).key), resourceFor('/api/weather/advisories/gairmet.json').key], 'advisories');
  signal.addEventListener('abort', () => cache.retain([], 'advisories'), { once: true });
  for (const [product, state] of states) {
    cache.observe(resource(product), payload => {
      if (state.publication?.sha256 !== payload.sha256 || state.publication.checkedAt !== payload.checkedAt) {
        state.publication = { checkedAt: payload.checkedAt, sha256: payload.sha256 };
        state.evidenceId = payload.headers['x-weather-evidence'] ?? null;
        state.invalid = true; state.unresolvedRecords = 0; state.interpretation = null;
        try {
          const value: unknown = JSON.parse(payload.body.toString());
          if (isAwcAdvisorySnapshot(value) && value.product === product && value.checkedAt === payload.checkedAt) {
            state.unresolvedRecords = value.issues?.length ?? 0; state.invalid = false;
            state.interpretation = interpretation(value);
            state.legacySource = product === 'gairmet' && value.source !== GAIRMET_SOURCE;
          }
        } catch { /* Invalid saved output must never imply complete coverage. */ }
      }
      if (!cache.failure(resource(product))) failures.recovered(product);
    }, signal);
  }
  return {
    async restore() {
      for (const product of products) {
        if (await cache.read(resource(product)) || product !== 'gairmet') continue;
        const legacy = await cache.read(resourceFor('/api/weather/advisories/gairmet.json'));
        if (legacy) {
          try {
            const value: unknown = JSON.parse(legacy.body.toString());
            if (isAwcAdvisorySnapshot(value) && value.product === product && value.checkedAt === legacy.checkedAt) await cache.put(resource(product), legacy);
          } catch { /* Invalid legacy data must not become a publication. */ }
        }
      }
    },
    refresh() {
      if (now() < clock) for (const state of states.values()) state.nextAttemptAt = 0;
      clock = now();
      for (const [product, state] of states) {
        if (signal.aborted || state.task || now() < state.nextAttemptAt) continue;
        // Acquisition cadence is independent of the retained publication's age.
        // G-AIRMET checks its minute-updated bulk file; other families refresh
        // early enough to finish before their 60-second delivery TTL.
        const maxAge = advisoryRefreshAge(product);
        state.task = cache.get(resource(product), state.legacySource ? 0 : maxAge, signal).then(async payload => {
          if (product === 'gairmet') {
            const body = Buffer.from(JSON.stringify(legacyAdvisories(JSON.parse(payload.body.toString()))));
            await cache.put(resourceFor('/api/weather/advisories/gairmet.json'), { ...payload, body, sha256: digest(body) });
          }
          state.nextAttemptAt = Math.max(now() + (product === 'gairmet' ? maxAge : 1000), payload.checkedAt + maxAge);
        }).catch(cause => {
          if (signal.aborted) return;
          failures.failed(product, sourceFailureCode(cause)); state.nextAttemptAt = now() + 30_000;
        }).finally(() => { state.task = undefined; });
      }
    },
    get status() {
      return Object.fromEntries([...states].map(([product, state]) => {
        const failure = cache.failure(resource(product));
        const issueDetail = state.unresolvedRecords && state.interpretation
          ? issueSummary(state.unresolvedRecords, state.interpretation, now()) : null;
        return [product, { endpoint: `/api/weather/advisories/${product === 'gairmet' ? 'gairmet-v3' : product}.json`,
          evidenceId: failure instanceof WeatherSourceError || failure instanceof WeatherPreparationError ? failure.evidenceId ?? null : state.evidenceId,
          errorDetail: failure instanceof Error ? failure.message.slice(0, 300) : issueDetail, ready: !state.invalid && !!state.publication && cache.isCurrent(resource(product), state.publication),
          checkedAt: state.publication?.checkedAt ?? null, preparing: !!state.task, nextAttemptAt: state.nextAttemptAt,
          unresolvedRecords: state.unresolvedRecords,
          interpretation: state.interpretation,
          error: failure ? sourceFailureCode(failure) : state.invalid ? 'invalid-source'
            : state.unresolvedRecords ? 'incomplete-advisories' : null }];
      }));
    },
    get diagnostics() { return failures.status; },
    async close() { await Promise.all([...states.values()].map(state => state.task)); },
  };
}
