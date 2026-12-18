import type { ApproachLeg } from '@zlayer/contracts';

/** Only compare unambiguous fixed crossings expressed in feet. Flight levels,
 * conditional legs and complex restrictions remain available as source text. */
export function terminalAltitude(leg: ApproachLeg) {
  if (!leg.altitude || !['IF', 'TF', 'CF', 'DF', 'RF', 'AF'].includes(leg.path)) return;
  const { first, second, restriction } = leg.altitude;
  if (!/^-?\d+$/.test(first)) return;
  const ft = Number(first);
  if (restriction === 'B' && /^-?\d+$/.test(second)) return { low: Math.min(ft, Number(second)), high: Math.max(ft, Number(second)) };
  if (second || !['', '+', '-'].includes(restriction)) return;
  return { low: restriction === '-' ? null : ft, high: restriction === '+' ? null : ft };
}

export function terminalConstraint(leg: ApproachLeg): string {
  const labels: string[] = [];
  const altitude = (value: string) => value.startsWith('FL') ? value : `${Number(value).toLocaleString('en-US')} ft`;
  if (leg.altitude?.first) {
    const { first, second, restriction } = leg.altitude;
    labels.push(restriction === '+' ? `≥ ${altitude(first)}` : restriction === '-' ? `≤ ${altitude(first)}` :
      restriction === 'B' && second ? `Between ${altitude(first)} and ${altitude(second)}` :
        `${altitude(first)}${second ? ` / ${altitude(second)}` : ''}${restriction && !['+', '-', 'B'].includes(restriction) ? ` (${restriction})` : ''}`);
  }
  if (leg.speed) labels.push(`${leg.speed.restriction === '+' ? '≥ ' : leg.speed.restriction === '-' ? '≤ ' : ''}${leg.speed.knots} kt`);
  if (leg.rnpNm !== undefined) labels.push(`RNP ${leg.rnpNm}`);
  return labels.join(' · ');
}
