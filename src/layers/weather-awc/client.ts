import { isAwcAdvisorySnapshot, type AwcAdvisoryProduct, type AwcAdvisorySnapshot } from '@zlayer/contracts';
import { InlinePublication } from './publication';
import { requestJson } from '../../core/data/request-json';
import { noaaAdvisoryUrl } from './advisory-endpoints';

export type AdvisoryState = { snapshot?: AwcAdvisorySnapshot; checkedAt?: number; error?: string; loading: boolean };
export const ADVISORY_REFRESH_MS = 5 * 60_000;

/** Whole successful snapshots replace their family, including an empty result.
 * Failures retain data without pretending a successful check occurred. */
export class AdvisoryClient {
  private readonly publications = new Map<AwcAdvisoryProduct, InlinePublication<AwcAdvisorySnapshot>>();

  constructor(readonly baseUrl: string, private readonly gateway = false) {}

  private publication(product: AwcAdvisoryProduct) {
    let publication = this.publications.get(product);
    if (!publication) {
      publication = new InlinePublication(product, this.baseUrl,
        (v): v is AwcAdvisorySnapshot => isAwcAdvisorySnapshot(v) && v.product === product,
        endpoint => this.gateway && (['/weather/awc/', '/weather/awc/snapshots/'].some(path =>
          endpoint === new URL(path, this.baseUrl).href) || product !== 'gairmet' && endpoint === noaaAdvisoryUrl(product)));
      this.publications.set(product, publication);
    }
    return publication;
  }

  restore(product: AwcAdvisoryProduct): AdvisoryState {
    const snapshot = this.publication(product).restore();
    return snapshot ? { snapshot, loading: false } : { loading: false };
  }

  async refresh(product: AwcAdvisoryProduct, signal: AbortSignal, now = Date.now()): Promise<AwcAdvisorySnapshot> {
    const snapshot = await requestJson(new URL(`${product === 'gairmet' && this.gateway ? 'gairmet-v3' : product}.json`, this.baseUrl).href, isAwcAdvisorySnapshot, 'AWC advisories', { signal });
    if (snapshot.product !== product || snapshot.checkedAt > now + 60_000) throw new Error('Weather feed has an invalid product or future source timestamp');
    return this.publication(product).accept(snapshot, signal, now);
  }
}
