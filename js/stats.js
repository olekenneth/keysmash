// Numbers about keys and runs. Pure (tests/stats.test.js).
//
// Per-key numbers are kept as { hits, misses, ms }, where ms is the total time the correct presses
// took. A run carries them compactly as [hits, misses, ms].

/** Adds the keys of a run to a running total. */
export function mergeKeys(total, runKeys) {
  for (const [k, v] of Object.entries(runKeys ?? {})) {
    const [hits, misses, ms] = Array.isArray(v) ? v : [v.hits, v.misses, v.ms];
    const t = (total[k] ??= { hits: 0, misses: 0, ms: 0 });
    t.hits += hits;
    t.misses += misses;
    t.ms += ms;
  }
  return total;
}

const median = (list) => {
  if (list.length === 0) return 0;
  const s = [...list].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * One row per key with how often it goes wrong, how long it takes and a weakness score:
 * wrong presses count most, slowness next. Keys pressed fewer than `min` times are left out.
 */
export function keyTable(keys, min = 4) {
  const rows = [];
  for (const [key, v] of Object.entries(keys ?? {})) {
    const tries = v.hits + v.misses;
    if (tries < min) continue;
    rows.push({ key, tries, errorRate: v.misses / tries, avgMs: v.hits > 0 ? v.ms / v.hits : 0 });
  }
  const mid = median(rows.filter((r) => r.avgMs > 0).map((r) => r.avgMs)) || 1;
  for (const r of rows) {
    const slow = r.avgMs > 0 ? Math.max(0, r.avgMs / mid - 1) : 0;
    r.weakness = r.errorRate * 2 + slow * 0.5;
  }
  return rows.sort((a, b) => b.weakness - a.weakness);
}

/** The keys most worth practising, worst first. */
export function weakKeys(keys, n = 8, min = 4) {
  return keyTable(keys, min)
    .filter((r) => r.weakness > 0.05 && [...r.key].length === 1)
    .slice(0, n)
    .map((r) => r.key);
}

/** 0 (fine) to 1 (bad) per key, for colouring the keyboard. */
export function heat(keys, min = 2) {
  const out = {};
  for (const r of keyTable(keys, min)) out[r.key] = Math.max(0, Math.min(1, r.weakness / 0.8));
  return out;
}

/** Is this run a new personal best? Compared within the same mode and variant, on score. */
export function isBest(run, best) {
  return !best || run.score > best.score;
}

export const bestKey = (run) => `${run.mode}:${run.variant}`;
