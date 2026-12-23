// The sprint: type a text for a fixed time, as in a typing test. Pure logic (tests/sprint.test.js).
//
// A wrong character is shown as typed and the cursor moves on; Backspace goes back. At the end of
// a line Enter is typed, and the indentation of the next line is filled in, as an editor does.

import { streakTier } from "./engine.js";

const MAX_KEY_MS = 2000;
const MAX_WRONG_RUN = 8; // after this many wrong characters in a row the cursor stops moving

/**
 * @param {object} o
 * @param {string} o.text
 * @param {number} o.durationMs
 * @param {() => string} [o.more]  called for more text when the end comes near; it starts with its own separator
 */
export function createSprint(o) {
  return {
    chars: [...o.text],
    state: [], // per position: "ok" | "bad" | "auto" (undefined = not reached)
    wrong: [], // what was typed where the state is "bad"
    pos: 0,
    more: o.more ?? null,
    durationMs: o.durationMs,
    time: 0,
    started: false,
    over: false,
    hits: 0,
    misses: 0,
    combo: 0,
    maxCombo: 0,
    words: 0, // words in a row typed without a wrong key (one that was corrected counts as wrong)
    maxWords: 0,
    wordLen: 0, // of the word being typed: its characters so far, and whether all of them were right at once
    wordClean: true,
    keys: {},
    lastHitAt: null,
  };
}

const keyOf = (s, ch) => {
  const k = ch === "\n" ? "⏎" : ch === " " ? "␣" : ch.toLowerCase();
  return (s.keys[k] ??= { hits: 0, misses: 0, ms: 0 });
};

function wrongRun(s) {
  let n = 0;
  for (let i = s.pos - 1; i >= 0 && s.state[i] !== "ok"; i--) if (s.state[i] === "bad") n++;
  return n;
}

function skipIndent(s) {
  while (s.pos < s.chars.length && (s.chars[s.pos] === " " || s.chars[s.pos] === "\t") && s.chars[s.pos - 1] !== undefined) {
    const prev = s.chars[s.pos - 1];
    const inIndent = prev === "\n" || (s.state[s.pos - 1] === "auto" && (prev === " " || prev === "\t"));
    if (!inIndent) break;
    s.state[s.pos] = "auto";
    s.pos++;
  }
}

/** A key: one character, "Enter" or "Backspace". Returns what happened. */
export function sprintType(s, key) {
  const events = [];
  if (s.over) return events;
  if (key === "Backspace") {
    if (s.pos === 0) return events;
    s.pos--;
    while (s.pos > 0 && s.state[s.pos] === "auto") {
      s.state[s.pos] = undefined;
      s.pos--;
    }
    s.state[s.pos] = undefined;
    s.wrong[s.pos] = undefined;
    events.push({ type: "back" });
    return events;
  }
  const ch = key === "Enter" ? "\n" : key;
  if ([...ch].length !== 1) return events;
  if (s.pos >= s.chars.length) return events;
  const expected = s.chars[s.pos];
  // The indentation is already there: a space or a tab typed out of habit at the start of a line is not a mistake.
  if ((ch === " " || ch === "\t") && ch !== expected && s.pos > 0 && (s.state[s.pos - 1] === "auto" || s.chars[s.pos - 1] === "\n")) return events;
  s.started = true;
  if (ch === expected) {
    s.state[s.pos] = "ok";
    s.pos++;
    s.hits++;
    s.combo++;
    if (s.combo > s.maxCombo) s.maxCombo = s.combo;
    const k = keyOf(s, expected);
    k.hits++;
    if (s.lastHitAt !== null) k.ms += Math.min(MAX_KEY_MS, s.time - s.lastHitAt);
    s.lastHitAt = s.time;
    events.push({ type: "hit", char: expected });
    if (expected === " " || expected === "\n") {
      // The end of a word: it counts when it had no wrong key in it.
      if (s.wordLen > 0 && s.wordClean) {
        s.words++;
        if (s.words > s.maxWords) s.maxWords = s.words;
        events.push({ type: "word", words: s.words });
        const tier = streakTier(s.words);
        if (tier) events.push({ type: "streak", words: s.words, tier });
      }
      s.wordLen = 0;
      s.wordClean = true;
    } else s.wordLen++;
    if (expected === "\n") skipIndent(s);
  } else {
    s.misses++;
    s.combo = 0;
    s.words = 0;
    s.wordClean = false;
    keyOf(s, expected).misses++;
    events.push({ type: "miss", char: ch, expected });
    if (wrongRun(s) < MAX_WRONG_RUN) {
      s.state[s.pos] = "bad";
      s.wrong[s.pos] = ch;
      s.pos++;
      if (expected === "\n") skipIndent(s);
    }
  }
  if (s.more && s.chars.length - s.pos < 150) {
    const extra = s.more();
    if (extra) s.chars.push(...extra);
  }
  if (s.pos >= s.chars.length) {
    s.over = true;
    events.push({ type: "over" });
  }
  return events;
}

/** Moves the clock. It starts with the first key. */
export function sprintStep(s, dt) {
  if (s.over || !s.started) return [];
  s.time += dt;
  if (s.time >= s.durationMs) {
    s.time = s.durationMs;
    s.over = true;
    return [{ type: "over" }];
  }
  return [];
}

/** Characters that stand correct now (errors that were left in do not count). */
export const correctChars = (s) => s.state.reduce((n, v) => n + (v === "ok" ? 1 : 0), 0);

export const sprintWpm = (s) => (s.time > 0 ? correctChars(s) / 5 / (s.time / 60000) : 0);
export const sprintRawWpm = (s) => (s.time > 0 ? (s.hits + s.misses) / 5 / (s.time / 60000) : 0);
export const sprintAccuracy = (s) => (s.hits + s.misses > 0 ? s.hits / (s.hits + s.misses) : 1);

export function sprintSummary(s, meta) {
  const keys = {};
  for (const [k, v] of Object.entries(s.keys)) if (v.hits + v.misses > 0) keys[k] = [v.hits, v.misses, Math.round(v.ms)];
  const speed = Math.round(sprintWpm(s) * 10) / 10;
  return {
    mode: meta.mode,
    variant: meta.variant,
    layout: meta.layout,
    durationMs: Math.round(s.time),
    score: Math.round(speed * sprintAccuracy(s) * 10),
    wpm: speed,
    rawWpm: Math.round(sprintRawWpm(s) * 10) / 10,
    accuracy: Math.round(sprintAccuracy(s) * 1000) / 1000,
    level: 0,
    chars: correctChars(s),
    maxCombo: s.maxCombo,
    maxWords: s.maxWords,
    at: meta.at,
    keys,
  };
}
