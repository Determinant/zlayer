import { distanceNm, type ProfileLeg } from '@zlayer/domain';

/** Map each displayed edge to its interval on NavLog's distance axis. */
export function profileLegSegments(leg: ProfileLeg) {
  const lengths = leg.coordinates.slice(1).map((point, i) => distanceNm(leg.coordinates[i]!, point));
  const length = lengths.reduce((sum, value) => sum + value, 0);
  if (!length) return [];
  let travelled = 0;
  return lengths.map((distance, i) => {
    const startNm = leg.startNm + travelled / length * (leg.endNm - leg.startNm);
    travelled += distance;
    return { startNm, endNm: travelled === length ? leg.endNm : leg.startNm + travelled / length * (leg.endNm - leg.startNm),
      from: leg.coordinates[i]!, to: leg.coordinates[i + 1]! };
  }).filter(segment => segment.endNm > segment.startNm);
}
