import { noticeRepresentation, type IcaoNotice, type LocalNotice } from './representation';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Printable Latin-1 and ASCII layout only. Check before tokenization: a byte
 * pair ending in NBSP must not become an ordinary word separator. */
function cleanBody(source: string): string | undefined {
  if (source.length > 256 * 1024 || !/[\u00a1-\u00ff]|&#/.test(source) ||
    /[^\x09-\x0d\x20-\x7e\u00a1-\u00ff]/.test(source) || /[\u00c2\u00c3][\u0080-\u00bf]/.test(source)) return;
  const body = noticeRepresentation(source)?.text;
  return body && /[\u00a1-\u00ff]/.test(body) && !/[^\x20-\x7e\u00a1-\u00ff]/.test(body) &&
    !/[\u00c2\u00c3][\u0080-\u00bf]/.test(body) ? body : undefined;
}

/** A candidate comparison only; the evidence owner must bind complete notices.
 * Decode the whole original byte sequence once, before whitespace/XML lexical
 * handling. Invalid, partial or repeated encodings cannot match a clean body. */
export function utf8BodyWitness(source: string) {
  const body = cleanBody(source);
  if (!body) return;
  const matches = (value: string): 'clean' | 'encoded' | undefined => {
    if (cleanBody(value) === body) return 'clean';
    if (value.length > 256 * 1024 || /[^\x00-\xff]/.test(value)) return;
    try {
      const decoded = decoder.decode(Uint8Array.from(value, char => char.charCodeAt(0)));
      if (decoded !== value && cleanBody(decoded) === body) return 'encoded';
    } catch { /* A malformed UTF-8 byte sequence is not encoding evidence. */ }
    return;
  };
  return { body, matches };
}

/** Parsed field boundaries address original source bytes. Include following
 * whitespace because the last UTF-8 byte of à is Latin-1 NBSP. The normal lexer
 * intentionally excludes it from the final token; encoding evidence cannot. */
export function encodingBodySource(notice: IcaoNotice | LocalNotice): string {
  const { source, tokens } = notice.representation, segment = notice.segments[0]!;
  const start = notice.format === 'local' ? tokens[3]!.start : segment.start;
  let end = segment.end;
  while (end < source.length && /\s/.test(source[end]!)) end++;
  return source.slice(start, end);
}
