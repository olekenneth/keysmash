// What falls and what is typed: turns a layout, a word list or code into the `next` function of
// the rain (js/engine.js) and into the text of a sprint (js/sprint.js). Pure: randomness is passed in.

import { stageAt } from "./layouts.js";

const pick = (list, random) => list[Math.floor(random() * list.length)];

/** Single keys, in the order a typing course introduces them. New keys fall more often. */
export function keysSource(layoutId) {
  return (level, random) => {
    const stage = stageAt(layoutId, level);
    const ch = pick(random() < 0.55 ? stage.fresh : stage.all, random);
    if (!stage.cs) return { text: ch.toUpperCase(), cs: false };
    // The last stage is typed exactly as shown, capitals included.
    return { text: random() < 0.3 ? ch.toUpperCase() : ch, cs: true };
  };
}

/** Words that get longer with the level. */
export function wordsSource(words) {
  const byLength = [...words].sort((a, b) => a.length - b.length);
  return (level, random) => {
    const max = 3 + Math.floor(level / 2);
    let n = byLength.findIndex((w) => w.length > max);
    if (n < 0) n = byLength.length;
    n = Math.max(n, Math.min(20, byLength.length));
    // From level 10 the short words thin out, so the long ones are not drowned.
    const from = level >= 10 ? Math.floor(n * 0.3) : 0;
    return { text: byLength[from + Math.floor(random() * (n - from))], cs: false };
  };
}

/** Code tokens, shortest first; typed exactly as shown. */
export function codeSource(tokens) {
  return (level, random) => {
    const n = Math.min(tokens.length, 14 + level * 5);
    return { text: tokens[Math.floor(random() * n)], cs: true };
  };
}

/** Practice on the given keys: words that have them, and the keys on their own. */
export function weakSource(words, weak) {
  const set = new Set(weak.map((c) => c.toLowerCase()));
  const letters = weak.filter((c) => c.toLowerCase() !== c.toUpperCase());
  const having = words.filter((w) => [...w].some((c) => set.has(c)));
  return (level, random) => {
    if (having.length >= 3 && random() < 0.6 && level > 1) {
      const max = 4 + Math.floor(level / 2);
      const fit = having.filter((w) => w.length <= max);
      return { text: pick(fit.length >= 3 ? fit : having, random), cs: false };
    }
    const ch = pick(weak, random);
    return letters.includes(ch) ? { text: ch.toUpperCase(), cs: false } : { text: ch, cs: true };
  };
}

/** A user's own text as rain: its words, in random order. */
export function packSource(content, kind) {
  const items = [...new Set(content.split(/\s+/).filter((w) => w.length > 0 && w.length <= 24))];
  if (items.length === 0) items.push("empty");
  return (_level, random) => ({ text: pick(items, random), cs: kind === "code" });
}

/** Endless text for the word sprint. The common words come up most. */
export function sprintWords(words, random, count = 120) {
  const common = words.slice(0, Math.min(words.length, 200));
  const out = [];
  let last = "";
  while (out.length < count) {
    const w = pick(random() < 0.75 ? common : words, random);
    if (w === last) continue;
    out.push(w);
    last = w;
  }
  return out.join(" ");
}

/** Snippets for the code sprint, in random order with none repeated until all are used. */
export function sprintCode(snippets, random) {
  const order = snippets.map((s) => [random(), s]).sort((a, b) => a[0] - b[0]);
  return order.map((x) => x[1]).join("\n");
}

/** A pack as sprint text: prose is flattened to single spaces, code keeps its lines. */
export function sprintPack(content, kind, random) {
  if (kind === "code") return content.replace(/\r/g, "").replace(/[ \t]+$/gm, "").trim();
  if (kind === "words") return sprintWords(content.split(/\s+/).filter(Boolean), random);
  return content.replace(/\s+/g, " ").trim();
}
