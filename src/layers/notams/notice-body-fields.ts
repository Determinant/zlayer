import { notamTime } from './validity';
import { isNotamSubject, surfaceSubjectCodes } from './subjects';

export type BodyFieldComparison = { outcome: 'equal' | 'recovered' | 'contradictory' | 'unsupported';
  rule?: 'monitoring-interval' | 'observation-separator' | 'subject-omission' };
type Validity = { startsAt: number | null; endsAt: number | null };

/** Recognize one named field, leaving all surrounding prose opaque and exact.
 * FAA 7930.2, movement-area NOTAMs: observation and monitoring hours are separate
 * from notice validity. No surface, contaminant, Q code or airport is inferred. */
function monitoring(text: string) {
  const field = text.indexOf(' COND NOT MNT '), observation = text.lastIndexOf(' OBS AT ', field);
  if (field < 0 || field !== text.lastIndexOf(' COND NOT MNT ') || observation < 0 ||
    !/\bFICON\b/.test(text.slice(0, observation))) return;
  const begin = observation + ' OBS AT '.length;
  const match = /^(\d{10})(\.)? COND NOT MNT (?:(\d{10})\s*-\s*(\d{10}))?(\..*)$/.exec(text.slice(begin));
  if (!match) return;
  return { prefix: text.slice(0, begin) + match[1], observed: notamTime('20' + match[1]),
    start: match[3] ? notamTime('20' + match[3]) : undefined,
    end: match[4] ? notamTime('20' + match[4]) : undefined, suffix: match[5]! };
}

function validMonitoring(full: NonNullable<ReturnType<typeof monitoring>>, validity: Validity) {
  return full.observed !== null && full.start != null && full.end != null &&
    full.observed <= full.start && full.start < full.end && validity.startsAt !== null && validity.endsAt !== null &&
    full.start >= validity.startsAt && full.end <= validity.endsAt;
}

/** A shared blank monitoring slot cannot corroborate a complete airport report. */
export function monitoredSurfaceSubject(text: string, validity: Validity) {
  const subject = text.split(' ', 1)[0];
  if (subject !== 'RWY' && subject !== 'TWY' && subject !== 'APRON') return;
  const field = monitoring(text);
  return field && validMonitoring(field, validity) ? surfaceSubjectCodes[subject] : undefined;
}

/** Equality needs no operational grammar. Recovery does: an explicitly empty
 * monitoring slot may match a supplied complete slot, never different supplied
 * hours. Inputs are already lexical comparison views: never decode a parsed
 * field a second time. Publication selects an original whole body. */
export function compareBodyFields(witness: string, source: string, validity: Validity): BodyFieldComparison {
  if (witness === source) return { outcome: 'equal' };
  const full = monitoring(witness), other = monitoring(source);
  if (!full || !other) return { outcome: 'contradictory' };
  if (!validMonitoring(full, validity)) return { outcome: 'unsupported' };
  if (full.prefix !== other.prefix || full.suffix !== other.suffix ||
    other.start !== undefined && other.start !== full.start || other.end !== undefined && other.end !== full.end)
    return { outcome: 'contradictory' };
  return { outcome: 'recovered', rule: other.start === undefined ? 'monitoring-interval' : 'observation-separator' };
}

/** A conversion may encode the native leading surface keyword in Q instead of
 * repeating it in E. Only that one keyword may be omitted; the entire remainder
 * must still match through the ordinary named-field comparisons. The caller
 * must also require an intact native body and a complete unabridged N conversion.
 * This never supplies a missing keyword to native or primary source text. */
export function compareConvertedBodyFields(witness: string, source: string, validity: Validity, code: string): BodyFieldComparison {
  const direct = compareBodyFields(witness, source, validity);
  if (direct.outcome === 'equal' || direct.outcome === 'recovered') return direct;
  const at = witness.indexOf(' '), subject = witness.slice(0, at);
  if (at < 0 || !Object.hasOwn(surfaceSubjectCodes, subject) || !/^Q[A-Z]{4}$/.test(code) ||
    surfaceSubjectCodes[subject as keyof typeof surfaceSubjectCodes] !== code.slice(1, 3) ||
    isNotamSubject(source.split(' ', 1)[0]!)) return direct;
  const remainder = compareBodyFields(witness.slice(at + 1), source, validity);
  return remainder.outcome === 'equal' || remainder.outcome === 'recovered'
    ? { outcome: 'recovered', rule: 'subject-omission' } : remainder;
}
