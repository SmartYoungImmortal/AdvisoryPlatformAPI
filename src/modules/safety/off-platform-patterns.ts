/**
 * The ways a conversation leaves the platform, as the API looks for them (CF-08).
 *
 * The patterns mirror `components/chat/chat-logic.ts` in the web repository, which warns the
 * reader of a thread about the same five kinds. Change both together: the console should flag
 * what the thread warned about. The test cases are mirrored too.
 */

/** As `off_platform_flags.matched_pattern` names them, and as the seed writes them. */
export type OffPlatformKind =
  | 'phone number'
  | 'line id'
  | 'email address'
  | 'bank account'
  | 'outside link';

type Match = {
  readonly kind: OffPlatformKind;
  readonly start: number;
  readonly end: number;
};

const EMAIL_LOCAL = /[a-z0-9._%+-]/i;
const EMAIL_DOMAIN = /[a-z0-9.-]/i;
const LETTER = /[a-z]/i;

/**
 * Email addresses, as `name@label.label.tld` with a top level of two letters
 * or more: the matches `/[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}/gi` gives,
 * found by scanning out from each `@` instead, because that pattern's labels
 * and top level overlap and backtrack on a long run.
 */
function findEmails(
  text: string,
): { readonly start: number; readonly end: number }[] {
  const found: { start: number; end: number }[] = [];
  let floor = 0;
  let at = text.indexOf('@');
  while (at >= 0) {
    const email = emailAround(text, at, floor);
    if (email) {
      found.push(email);
      floor = email.end;
    }
    // The next search starts after this address, or after this "@".
    at = text.indexOf('@', email ? email.end : at + 1);
  }
  return found;
}

/**
 * The address around the "@" at `at`, its name reaching back no further than
 * `floor` (the end of the previous one); null when there is none.
 */
function emailAround(
  text: string,
  at: number,
  floor: number,
): { start: number; end: number } | null {
  let start = at;
  while (start > floor && EMAIL_LOCAL.test(text[start - 1])) start -= 1;
  if (start === at) return null;
  let stop = at + 1;
  while (stop < text.length && EMAIL_DOMAIN.test(text[stop])) stop += 1;
  const end = emailDomainEnd(text, at + 1, stop);
  return end === null ? null : { start, end };
}

/**
 * Where the domain in `text[from, to)` ends: after the longest run of
 * non-empty labels, each closed by a dot, that is followed by two letters or
 * more (the top level, as many letters as follow). Null when there is none.
 */
function emailDomainEnd(text: string, from: number, to: number): number | null {
  let best: number | null = null;
  let labelStart = from;
  for (let i = from; i < to; i += 1) {
    if (text[i] !== '.') continue;
    if (i === labelStart) break; // An empty label: no label run reaches past it.
    let tld = i + 1;
    while (tld < text.length && LETTER.test(text[tld])) tld += 1;
    if (tld - (i + 1) >= 2) best = tld;
    labelStart = i + 1;
  }
  return best;
}

const LINK =
  /\b(?:https?:\/\/|www\.)\S+|\b(?:line\.me|lin\.ee|wa\.me|t\.me|m\.me|fb\.me|facebook\.com|instagram\.com)\/\S*/gi;

/**
 * A LINE id is only an id beside the word for it: "line" alone is an English
 * word, so it takes an "id", a colon or an @-handle to count.
 */
const LINE_ID = [
  /(?:\bline\s*id|ไลน์\s*ไอดี|ไอดีไลน์)\s*(?:[:：]\s*)?@?[a-z0-9][a-z0-9._-]{2,}/gi,
  /(?:\bline|ไลน์|ไลน)\s*[:：]\s*@?[a-z0-9][a-z0-9._-]{2,}/gi,
  /(?:\bline|ไลน์|ไลน)\s*@[a-z0-9][a-z0-9._-]{2,}/gi,
];

/** A run of digits with the separators people type between them. */
const DIGIT_RUN = /\+?\d[\d\s.-]{7,16}\d/g;

/** Thai numbers: a leading 0 and 9 or 10 digits, or the same after +66. */
function isPhone(digits: string): boolean {
  return /^0\d{8,9}$/.test(digits) || /^66\d{8,9}$/.test(digits);
}

const BANK_WORDS =
  /(บัญชี|กสิกร|กรุงเทพ|กรุงไทย|ไทยพาณิชย์|กรุงศรี|ทหารไทย|ออมสิน|ธนชาต|โอน|พร้อมเพย์|\bscb\b|\bkbank\b|\bbbl\b|\bktb\b|\bttb\b|promptpay)/i;

/** The shape Thai banks print an account number in, e.g. `123-4-56789-0`. */
const BANK_SHAPE = /^\d{3}-\d-\d{5}-\d$/;

function findMatches(text: string): Match[] {
  const found: Match[] = [];
  const add = (kind: OffPlatformKind, re: RegExp) => {
    for (const m of text.matchAll(re)) {
      found.push({ kind, start: m.index, end: m.index + m[0].length });
    }
  };

  for (const email of findEmails(text))
    found.push({ kind: 'email address', ...email });
  add('outside link', LINK);
  for (const re of LINE_ID) add('line id', re);

  for (const m of text.matchAll(DIGIT_RUN)) {
    const raw = m[0].trim();
    const digits = raw.replaceAll(/\D/g, '');
    const start = m.index + m[0].indexOf(raw);
    if (isPhone(digits)) {
      found.push({ kind: 'phone number', start, end: start + raw.length });
      continue;
    }
    const before = text.slice(Math.max(0, start - 24), start);
    if (
      digits.length >= 10 &&
      digits.length <= 12 &&
      (BANK_SHAPE.test(raw) || BANK_WORDS.test(before))
    ) {
      found.push({ kind: 'bank account', start, end: start + raw.length });
    }
  }

  // First come wins where two patterns caught the same characters (a LINE
  // handle inside an email address, a link that ends in digits).
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Match[] = [];
  for (const match of found) {
    const last = kept.at(-1);
    if (last && match.start < last.end) continue;
    kept.push(match);
  }
  return kept;
}

/** The kinds a message carries, once each, in the order they appear. */
export function findOffPlatformKinds(text: string): OffPlatformKind[] {
  return [...new Set(findMatches(text).map((match) => match.kind))];
}
