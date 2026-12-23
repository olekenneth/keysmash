// The rules of the falling-letters game ("rain"). Pure logic: no DOM, no clock and no Math.random,
// so the same code runs in the browser and in the tests (tests/engine.test.js).
//
// Vertical positions are fractions of the board height (0 = top, 1 = bottom), so the difficulty
// is the same on a phone and on a big screen.

/** Small seeded random number generator (mulberry32). Returns a function giving numbers in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// How each kind of rain gets harder. `fall` is board heights per second at level 1 and grows by
// `fallGrowth` per level; `interval` is seconds between drops at level 1 and shrinks by
// `intervalDecay` per level. Neither is capped at a comfortable value: every run ends.
export const TUNING = {
  keys: { fall: 1 / 12, fallGrowth: 1.08, interval: 1.5, intervalDecay: 0.915, minInterval: 0.1, perChar: 0, need: 8, needGrowth: 2 },
  words: { fall: 1 / 16, fallGrowth: 1.05, interval: 0.6, intervalDecay: 0.925, minInterval: 0.04, perChar: 1, need: 16, needGrowth: 3 },
  code: { fall: 1 / 18, fallGrowth: 1.05, interval: 0.8, intervalDecay: 0.925, minInterval: 0.05, perChar: 1, need: 14, needGrowth: 3 },
};

export const START_LIVES = 3;
const MISS_PUSH = 0.02; // a wrong key pushes everything down this much: mashing the keyboard loses
const MISS_COST = 5;
const MAX_KEY_MS = 2000; // a pause longer than this is not counted as the time a key took
const BREATHER_MS = 1200; // quiet time after a life is lost
const EMPTY_REFILL_MS = 150;
const GOLD_CHANCE = 0.04;

/** The lengths of a streak of words typed without a single wrong key that are shouted about. */
export const STREAKS = [5, 10, 20, 30, 50, 75, 100];
/** How big a streak of `n` flawless words is: 1, 2, ... when `n` is one of the lengths to shout about (and every 50th after them), otherwise 0. */
export function streakTier(n) {
  const i = STREAKS.indexOf(n);
  if (i >= 0) return i + 1;
  return n > 100 && n % 50 === 0 ? STREAKS.length + 1 : 0;
}
/**
 * Where a streak of `n` flawless words stands, for a meter: `heat` is how many of the lengths it has passed (0 before
 * the first), `next` the length that comes next, and `fill` how far it is from the last one to that (0 to 1).
 */
export function streakMeter(n) {
  const passed = STREAKS.filter((x) => x <= n);
  const over = n >= 100 ? Math.floor((n - 100) / 50) : 0;
  const last = n >= 100 ? 100 + over * 50 : (passed.at(-1) ?? 0);
  const next = n >= 100 ? last + 50 : STREAKS[passed.length];
  return { heat: passed.length + over, next, fill: (n - last) / (next - last) };
}
const WAVE_EVERY = 5;

/**
 * @param {object} o
 * @param {'keys'|'words'|'code'} o.kind
 * @param {(level: number, random: () => number, state: object) => {text: string, cs?: boolean}} o.next  what falls next
 * @param {() => number} o.random
 * @param {number} [o.cols]   width of the board in character cells
 * @param {number} [o.level]  level to start at
 * @param {boolean} [o.zen]   practice: no lives, no speeding up
 */
export function createRain(o) {
  return {
    kind: o.kind,
    tune: TUNING[o.kind],
    next: o.next,
    random: o.random,
    cols: o.cols ?? 30,
    zen: !!o.zen,
    startLevel: o.level ?? 1,
    level: o.level ?? 1,
    progress: 0,
    drops: [],
    nextId: 1,
    target: null,
    time: 0,
    spawnIn: 400,
    restUntil: 0, // no early refill before this time (the quiet moment after a life is lost)
    burst: 0,
    lives: START_LIVES,
    score: 0,
    combo: 0,
    maxCombo: 0,
    words: 0, // words (drops of more than a key) cleared in a row without a wrong key or a drop landing
    maxWords: 0,
    hits: 0,
    misses: 0,
    cleared: 0,
    lost: 0,
    keys: {},
    lastHitAt: null,
    over: false,
  };
}

export const fallSpeed = (s) => s.tune.fall * s.tune.fallGrowth ** (s.level - 1);

export function spawnInterval(s, length) {
  const base = Math.max(s.tune.minInterval, s.tune.interval * s.tune.intervalDecay ** (s.level - 1));
  return 1000 * base * (s.tune.perChar ? length + 1 : 1);
}

export const levelNeed = (s) => s.tune.need + s.tune.needGrowth * s.level;

/** Points multiplier from the streak of correct keys. */
export const multiplier = (combo) => Math.min(8, 1 + Math.floor(combo / 10));

export const wpm = (s) => (s.time > 0 ? s.hits / 5 / (s.time / 60000) : 0);
export const accuracy = (s) => (s.hits + s.misses > 0 ? s.hits / (s.hits + s.misses) : 1);

const same = (drop, expected, typed) => typed === expected || (!drop.cs && typed.toLowerCase() === expected.toLowerCase());

function pickColumn(s, length) {
  const max = Math.max(0, s.cols - length);
  let best = 0;
  let bestCrowd = Infinity;
  for (let i = 0; i < 12; i++) {
    const x = Math.floor(s.random() * (max + 1));
    let crowd = 0;
    for (const d of s.drops) {
      const overlap = x < d.x + d.text.length + 1 && d.x < x + length + 1;
      if (overlap) crowd += d.y < 0.2 ? 10 : 1;
    }
    if (crowd === 0) return x;
    if (crowd < bestCrowd) {
      bestCrowd = crowd;
      best = x;
    }
  }
  return best;
}

function spawn(s) {
  // Two drops that start with the same character make it unclear which one a key is for.
  let item = s.next(s.level, s.random, s);
  for (let i = 0; i < 6 && s.drops.some((d) => same(d, d.text[0], item.text[0]) && same(item, item.text[0], d.text[0])); i++) {
    item = s.next(s.level, s.random, s);
  }
  const drop = {
    id: s.nextId++,
    text: item.text,
    cs: !!item.cs,
    typed: 0,
    x: pickColumn(s, item.text.length),
    y: 0,
    gold: !s.zen && s.level >= 3 && s.random() < GOLD_CHANCE,
    bornAt: s.time,
  };
  s.drops.push(drop);
  return drop;
}

/** Moves time forward by `dt` milliseconds. Returns what happened, for the sound and the picture. */
export function step(s, dt) {
  const events = [];
  if (s.over) return events;
  s.time += dt;
  const dy = (fallSpeed(s) * dt) / 1000;
  let landed = null;
  for (const d of s.drops) {
    d.y += dy;
    if (d.y >= 1 && !landed) landed = d;
  }
  if (landed) {
    s.lost++;
    s.combo = 0;
    s.words = 0;
    const expected = landed.text[landed.typed];
    key(s, expected).misses++;
    if (s.zen) {
      s.drops = s.drops.filter((d) => d !== landed);
      if (s.target === landed.id) s.target = null;
      events.push({ type: "lost", drop: landed });
    } else {
      // The board is swept when a life goes, so one slip does not take all three lives at once.
      s.lives--;
      events.push({ type: "life", drop: landed, swept: s.drops.slice() });
      s.drops = [];
      s.target = null;
      s.burst = 0;
      s.spawnIn = BREATHER_MS;
      s.restUntil = s.time + BREATHER_MS;
      if (s.lives <= 0) {
        s.over = true;
        events.push({ type: "over" });
        return events;
      }
    }
  }
  s.spawnIn -= dt;
  // An empty board is refilled at once: the pace follows a fast typist instead of making them wait.
  if (s.drops.length === 0 && s.spawnIn > EMPTY_REFILL_MS && s.time >= s.restUntil) s.spawnIn = EMPTY_REFILL_MS;
  if (s.spawnIn <= 0) {
    const drop = spawn(s);
    events.push({ type: "spawn", drop });
    let wait = spawnInterval(s, drop.text.length);
    if (s.burst > 0) {
      s.burst--;
      wait *= 0.35;
    }
    s.spawnIn = wait;
  }
  return events;
}

function key(s, ch) {
  const k = ch === " " ? "␣" : ch.toLowerCase(); // a space is kept as "␣", so every key is a visible character
  return (s.keys[k] ??= { hits: 0, misses: 0, ms: 0 });
}

function clear(s, drop, events) {
  s.drops = s.drops.filter((d) => d !== drop);
  if (s.target === drop.id) s.target = null;
  s.cleared++;
  const height = Math.max(0, 1 - drop.y);
  let gained = Math.round(drop.text.length * (10 + 10 * height) * multiplier(s.combo));
  if (drop.gold) {
    // A golden drop takes everything else on the board with it.
    for (const d of s.drops) gained += d.text.length * 5;
    events.push({ type: "bomb", drop, swept: s.drops.slice() });
    s.drops = [];
    s.target = null;
  }
  s.score += gained;
  if (s.kind !== "keys") {
    s.words++;
    if (s.words > s.maxWords) s.maxWords = s.words;
  }
  events.push({ type: "clear", drop, gained, words: s.words });
  const tier = s.kind === "keys" ? 0 : streakTier(s.words);
  if (tier) events.push({ type: "streak", words: s.words, tier });
  if (s.zen) return;
  s.progress += drop.text.length;
  while (s.progress >= levelNeed(s)) {
    s.progress -= levelNeed(s);
    s.level++;
    events.push({ type: "level", level: s.level });
    if (s.level % WAVE_EVERY === 0) {
      s.burst = 3 + Math.floor(s.level / WAVE_EVERY);
      s.spawnIn = Math.min(s.spawnIn, 300);
      events.push({ type: "wave", level: s.level });
    }
  }
}

function hit(s, drop, expected, events) {
  drop.typed++;
  s.hits++;
  s.combo++;
  if (s.combo > s.maxCombo) s.maxCombo = s.combo;
  const k = key(s, expected);
  k.hits++;
  // The time a key took: since the key before it, or since its drop appeared if that is later.
  k.ms += Math.min(MAX_KEY_MS, s.time - Math.max(s.lastHitAt ?? 0, drop.bornAt));
  s.lastHitAt = s.time;
  events.push({ type: "hit", drop, char: expected });
  if (drop.typed >= drop.text.length) clear(s, drop, events);
  else s.target = drop.id;
}

function miss(s, expected, typed, events) {
  s.misses++;
  s.combo = 0;
  s.words = 0;
  if (expected) key(s, expected).misses++;
  if (!s.zen) {
    s.score = Math.max(0, s.score - MISS_COST);
    for (const d of s.drops) d.y += MISS_PUSH;
  }
  events.push({ type: "miss", char: typed, expected });
}

/** A typed character. The lowest drop that starts with it becomes the target until it is finished. */
export function type(s, ch) {
  const events = [];
  if (s.over || !ch) return events;
  const target = s.target === null ? null : s.drops.find((d) => d.id === s.target);
  if (target) {
    const expected = target.text[target.typed];
    if (same(target, expected, ch)) hit(s, target, expected, events);
    else miss(s, expected, ch, events);
    return events;
  }
  let best = null;
  for (const d of s.drops) if (same(d, d.text[0], ch) && (!best || d.y > best.y)) best = d;
  if (best) hit(s, best, best.text[0], events);
  else miss(s, null, ch, events);
  return events;
}

/** Lets go of a half-typed word (Backspace or Escape), so another one can be taken first. */
export function release(s) {
  const target = s.target === null ? null : s.drops.find((d) => d.id === s.target);
  if (target) target.typed = 0;
  s.target = null;
}

/** The drop closest to the bottom: the one to deal with first. */
export function lowest(s) {
  let best = null;
  for (const d of s.drops) if (!best || d.y > best.y) best = d;
  return best;
}

/** What a finished run is remembered as (the shape the API and the local history share). */
export function summary(s, meta) {
  const keys = {};
  for (const [k, v] of Object.entries(s.keys)) if (v.hits + v.misses > 0) keys[k] = [v.hits, v.misses, Math.round(v.ms)];
  return {
    mode: meta.mode,
    variant: meta.variant,
    layout: meta.layout,
    durationMs: Math.round(s.time),
    score: s.score,
    wpm: Math.round(wpm(s) * 10) / 10,
    accuracy: Math.round(accuracy(s) * 1000) / 1000,
    level: s.level,
    chars: s.hits,
    maxCombo: s.maxCombo,
    maxWords: s.maxWords,
    at: meta.at,
    keys,
  };
}
