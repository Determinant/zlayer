/** Existing offline weather catalogs and files are keyed by the original
 * absolute URL. Change only the same-origin request sent over the network. */
export function infoRequestUrl(url: string): string {
  const origin = globalThis.location?.origin;
  return origin && url.startsWith(origin + '/api/weather/')
    ? origin + '/info-server' + url.slice(origin.length)
    : url;
}
