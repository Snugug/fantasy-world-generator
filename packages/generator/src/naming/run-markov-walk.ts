// `isNextCharAllowed`, `hasDisallowedRepeats`, `isValidGeneratedWord`, `capitalizeWord`, `stripDisallowedRepeats`, `synthesizeFallbackWord` and what goes with them.
import {
  containsVowel,
  hyphenCount,
  isVowel,
  lastSegmentHasVowel,
  lastSegmentLength,
  type MarkovModel,
  trailingRunLength,
} from './build-markov-model.js';
import type { Prng } from '@fantasy-maps/core';

function isNextCharAllowed(
  chars: readonly string[],
  next: string,
  minLen: number,
  maxLen: number,
  repeatable: ReadonlySet<string>,
  maxConsonantRun: number,
): boolean {
  const len = chars.length;

  if (next === '$') {
    if (len < minLen) return false;
    if (len === 0 || chars[len - 1] === '-') return false;
    if (!lastSegmentHasVowel(chars)) return false;
    if (hyphenCount(chars) > 0 && lastSegmentLength(chars) < 2) return false;
    if (!containsVowel(chars.join(''))) return false;
    return true;
  }

  if (len >= maxLen) return false;

  if (next === '-') {
    if (len < 2 || len > maxLen - 3) return false;
    if (chars[len - 1] === '-') return false;
    if (hyphenCount(chars) >= 1) return false;
    if (!lastSegmentHasVowel(chars)) return false;
    return true;
  }

  const prev1 = len >= 1 ? chars[len - 1]! : '';
  const prev2 = len >= 2 ? chars[len - 2]! : '';
  if (next === prev1) {
    if (!repeatable.has(next)) return false;
    if (next === prev2) return false;
  }

  const nextIsVowel = isVowel(next);
  if (nextIsVowel) {
    if (trailingRunLength(chars, true) >= 3) return false;
  } else {
    const consRun = trailingRunLength(chars, false);
    if (consRun >= maxConsonantRun) return false;
  }

  return true;
}

function hasDisallowedRepeats(word: string, repeatable: ReadonlySet<string>): boolean {
  const lower = word.toLowerCase();
  let run = 1;
  for (let i = 1; i < lower.length; i++) {
    const ch = lower[i]!;
    if (ch === lower[i - 1]) {
      run++;
      if (run > 2 || !repeatable.has(ch) || ch === '-') {
        return true;
      }
    } else {
      run = 1;
    }
  }
  return false;
}

export function isValidGeneratedWord(
  raw: string,
  minLen: number,
  maxLen: number,
  repeatable: ReadonlySet<string>,
): boolean {
  if (raw.length < minLen || raw.length > maxLen) return false;
  if (raw.startsWith('-') || raw.endsWith('-') || raw.includes('--')) return false;
  if (hasDisallowedRepeats(raw, repeatable)) return false;
  if (!containsVowel(raw)) return false;

  const segments = raw.split('-');
  for (const seg of segments) {
    if (seg.length < 2 || !containsVowel(seg)) return false;
  }
  return true;
}

export function capitalizeWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/(^|[-\s])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}

function stripDisallowedRepeats(
  chars: readonly string[],
  repeatable: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  for (const ch of chars) {
    if (ch === '-' && (out.length === 0 || out[out.length - 1] === '-')) continue;
    const len = out.length;
    if (len >= 1 && out[len - 1] === ch) {
      if (!repeatable.has(ch) || ch === '-') continue;
      if (len >= 2 && out[len - 2] === ch) continue;
    }
    out.push(ch);
  }
  return out;
}

export function synthesizeFallbackWord(
  model: MarkovModel,
  minLen: number,
  maxLen: number,
  repeatable: ReadonlySet<string>,
  rng: Prng,
  attemptOffset: number,
): string {
  const chars: string[] = [];
  const s1 = model.stems[(attemptOffset + rng.int(0, model.stems.length - 1)) % model.stems.length]!;
  const s2 = model.stems[(attemptOffset * 3 + rng.int(0, model.stems.length - 1)) % model.stems.length]!;

  const p1 = s1.replace(/-/g, '').slice(0, Math.max(2, Math.ceil(s1.length * 0.6)));
  const p2 = s2.replace(/-/g, '').slice(Math.floor(s2.length * 0.35));

  for (const ch of p1) chars.push(ch);
  if (chars.length > 0 && p2.length > 0 && !isVowel(chars[chars.length - 1]!) && !isVowel(p2[0]!)) {
    chars.push(rng.pick(model.vowels));
  }
  for (const ch of p2) {
    if (chars.length >= maxLen) break;
    chars.push(ch);
  }

  let cleaned = stripDisallowedRepeats(chars, repeatable);

  while (cleaned.length < minLen) {
    const needVowel = cleaned.length === 0 || !isVowel(cleaned[cleaned.length - 1]!);
    const pool = needVowel ? model.vowels : model.consonants;
    const candidates = pool.filter((ch) =>
      isNextCharAllowed(cleaned, ch, minLen, maxLen, repeatable, 3),
    );
    const picked = candidates.length > 0 ? rng.pick(candidates) : rng.pick(model.vowels);
    if (
      cleaned.length >= 1 &&
      picked === cleaned[cleaned.length - 1] &&
      !repeatable.has(picked)
    ) {
      const alt = model.vowels.find((v) => v !== picked) ?? 'a';
      cleaned.push(alt);
    } else {
      cleaned.push(picked);
    }
    cleaned = stripDisallowedRepeats(cleaned, repeatable);
  }

  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen);
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === '-') {
    cleaned.pop();
  }
  if (!containsVowel(cleaned.join('')) && cleaned.length > 0) {
    cleaned[cleaned.length - 1] = rng.pick(model.vowels);
  }

  return capitalizeWord(cleaned.join(''));
}

export function runMarkovWalk(
  model: MarkovModel,
  minLen: number,
  maxLen: number,
  repeatable: ReadonlySet<string>,
  rng: Prng,
  attempt: number,
): string | null {
  const chars: string[] = [];
  const smallCorpus = model.wordCount < 15;
  const maxConsonantRun = 3;

  for (let step = 0; step < maxLen + 4; step++) {
    const prev2 = chars.length >= 2 ? chars[chars.length - 2]! : '^';
    const prev1 = chars.length >= 1 ? chars[chars.length - 1]! : '^';

    const raw2 = model.order2.get(prev2 + prev1) ?? [];
    const raw1 = model.order1.get(prev1) ?? [];

    const allowEarlyExit = !(smallCorpus && attempt >= 2 && chars.length < maxLen - 2);

    const filterFn = (ch: string): boolean => {
      if (ch === '$' && !allowEarlyExit && (raw1.some((x) => x !== '$') || raw2.some((x) => x !== '$'))) {
        return false;
      }
      return isNextCharAllowed(chars, ch, minLen, maxLen, repeatable, maxConsonantRun);
    };

    const valid2 = raw2.filter(filterFn);
    const valid1 = raw1.filter(filterFn);

    let chosen: string | undefined;
    const preferBackoff =
      smallCorpus &&
      attempt > 0 &&
      valid1.length > 1 &&
      (valid2.length <= 1 || rng.next() < 0.35);

    if (!preferBackoff && valid2.length > 0) {
      chosen = rng.pick(valid2);
    } else if (valid1.length > 0) {
      chosen = rng.pick(valid1);
    } else if (chars.length >= minLen && isNextCharAllowed(chars, '$', minLen, maxLen, repeatable, maxConsonantRun)) {
      chosen = '$';
    } else {
      // Bridge dead-end short stems cleanly using corpus start/vowel/consonant distribution
      const needVowel = chars.length > 0 && trailingRunLength(chars, false) >= 2;
      const bridgePool = needVowel
        ? model.vowels
        : chars.length === 0
          ? model.starts
          : [...model.starts, ...model.vowels, ...model.consonants];
      const validBridge = bridgePool.filter((ch) =>
        isNextCharAllowed(chars, ch, minLen, maxLen, repeatable, maxConsonantRun),
      );
      if (validBridge.length > 0) {
        chosen = rng.pick(validBridge);
      } else {
        return null;
      }
    }

    if (chosen === '$') break;
    chars.push(chosen);
    if (chars.length >= maxLen) break;
  }

  const candidate = chars.join('');
  if (!isValidGeneratedWord(candidate, minLen, maxLen, repeatable)) {
    return null;
  }
  return capitalizeWord(candidate);
}
