import test from "node:test";
import assert from "node:assert/strict";
import { createRain, step, type, release, lowest, rng, multiplier, wpm, accuracy, summary, fallSpeed, spawnInterval, START_LIVES, streakTier, streakMeter } from "../js/engine.js";
import { keysSource, wordsSource, codeSource } from "../js/content.js";
import { WORDS } from "../js/data/words.js";
import { CODE } from "../js/data/code.js";
import { play } from "./sim.js";

const fixed = (...texts) => {
  let i = 0;
  return () => ({ text: texts[i++ % texts.length], cs: false });
};
const game = (next, o = {}) => createRain({ kind: "words", next, random: rng(7), ...o });
const until = (s, pred, max = 100000) => {
  const all = [];
  for (let t = 0; t < max && !pred(s); t += 10) all.push(...step(s, 10));
  return all;
};

test("the generator is repeatable", () => {
  const a = rng(42), b = rng(42);
  for (let i = 0; i < 50; i++) assert.equal(a(), b());
  assert.notEqual(rng(1)(), rng(2)());
});

test("a drop appears and a single key clears it", () => {
  const s = game(fixed("A"), { kind: "keys" });
  until(s, (x) => x.drops.length === 1);
  const ev = type(s, "a");
  assert.deepEqual(ev.map((e) => e.type), ["hit", "clear"]);
  assert.equal(s.drops.length, 0);
  assert.equal(s.hits, 1);
  assert.ok(s.score > 0);
});

test("a word is locked as the target until it is finished", () => {
  const s = game(fixed("cat", "dog"));
  until(s, (x) => x.drops.length === 2);
  type(s, "d");
  assert.equal(s.drops.find((d) => d.id === s.target).text, "dog");
  // "c" starts the other word, but the target is "dog": a miss, charged to the expected key.
  const ev = type(s, "c");
  assert.equal(ev[0].type, "miss");
  assert.equal(s.keys.o.misses, 1);
  type(s, "o");
  const done = type(s, "g");
  assert.ok(done.some((e) => e.type === "clear"));
  assert.equal(s.target, null);
});

test("with two drops starting alike, the lowest is taken", () => {
  const s = game(fixed("sun", "sea"));
  until(s, (x) => x.drops.length === 2);
  const low = lowest(s);
  type(s, "s");
  assert.equal(s.target, low.id);
});

test("letting go of a word resets it", () => {
  const s = game(fixed("cat", "dog"));
  until(s, (x) => x.drops.length === 2);
  type(s, "c");
  release(s);
  assert.equal(s.target, null);
  assert.ok(s.drops.every((d) => d.typed === 0));
  type(s, "d");
  assert.equal(s.drops.find((d) => d.id === s.target).text, "dog");
});

test("case matters only where the content says so", () => {
  const s = createRain({ kind: "code", random: rng(1), next: () => ({ text: "Ok", cs: true }) });
  until(s, (x) => x.drops.length === 1);
  assert.equal(type(s, "o")[0].type, "miss");
  assert.equal(type(s, "O")[0].type, "hit");
});

test("a wrong key costs: the streak ends, points go and everything moves down", () => {
  const s = game(fixed("abc"));
  until(s, (x) => x.drops.length === 1);
  type(s, "a");
  type(s, "b");
  const y = s.drops[0].y, score = s.score;
  s.score = 50;
  type(s, "x");
  assert.equal(s.combo, 0);
  assert.equal(s.score, 45);
  assert.ok(s.drops[0].y > y);
  assert.equal(s.misses, 1);
  assert.ok(score >= 0);
});

test("mashing the keyboard loses to typing nothing wrong", () => {
  const next = keysSource("qwerty");
  const careful = play({ kind: "keys", next, wpm: 30, errorRate: 0, seed: 3 });
  const masher = play({ kind: "keys", next, wpm: 30 / 0.3, errorRate: 0.7, seed: 3 });
  assert.ok(masher.over);
  assert.ok(careful.score > masher.score * 2, `${careful.score} vs ${masher.score}`);
});

test("a drop that lands takes a life and sweeps the board; three end the run", () => {
  const s = game(fixed("zzz"));
  const ev = until(s, (x) => x.lives < START_LIVES);
  assert.ok(ev.some((e) => e.type === "life"));
  assert.equal(s.drops.length, 0);
  assert.equal(s.lives, START_LIVES - 1);
  until(s, (x) => x.over, 600000);
  assert.ok(s.over);
  assert.equal(s.lives, 0);
  assert.deepEqual(step(s, 1000), []);
  assert.deepEqual(type(s, "z"), []);
});

test("it gets harder with every level, without a ceiling", () => {
  for (const kind of ["keys", "words", "code"]) {
    let prevFall = 0, prevWait = Infinity;
    for (const level of [1, 5, 10, 20, 30]) {
      const s = createRain({ kind, next: fixed("a"), random: rng(1), level });
      assert.ok(fallSpeed(s) > prevFall);
      assert.ok(spawnInterval(s, 5) < prevWait);
      prevFall = fallSpeed(s);
      prevWait = spawnInterval(s, 5);
    }
  }
});

test("every run ends, and a faster typist gets further", () => {
  const sources = { keys: keysSource("qwerty"), words: wordsSource(WORDS.en), code: codeSource(CODE.javascript.tokens) };
  for (const [kind, next] of Object.entries(sources)) {
    let prev = 0;
    for (const speed of [15, 40, 80, 140]) {
      const s = play({ kind, next, wpm: speed, errorRate: 0.03, seed: 11 });
      assert.ok(s.over, `${kind} at ${speed} wpm never ended (level ${s.level})`);
      assert.ok(s.time < 20 * 60000, `${kind} at ${speed} wpm took ${Math.round(s.time / 1000)} s`);
      assert.ok(s.level >= prev, `${kind}: ${speed} wpm reached level ${s.level}, slower reached ${prev}`);
      prev = s.level;
    }
  }
});

test("practice has no lives and does not speed up", () => {
  const s = play({ kind: "keys", next: keysSource("qwerty"), wpm: 5, zen: true, maxMinutes: 3 });
  assert.equal(s.over, false);
  assert.equal(s.level, 1);
  assert.equal(s.lives, START_LIVES);
  assert.ok(s.lost > 0);
});

test("the streak multiplies points up to a cap", () => {
  assert.equal(multiplier(0), 1);
  assert.equal(multiplier(10), 2);
  assert.equal(multiplier(1000), 8);
});

test("speed and precision are computed from what was typed", () => {
  const s = game(fixed("abcde"));
  until(s, (x) => x.drops.length === 1);
  for (const c of "abcdx") type(s, c);
  s.time = 60000;
  assert.equal(wpm(s), 4 / 5);
  assert.equal(accuracy(s), 0.8);
  const run = summary(s, { mode: "words", variant: "en", layout: "qwerty", at: 1 });
  assert.equal(run.chars, 4);
  assert.deepEqual(run.keys.e, [0, 1, 0]);
  assert.equal(run.keys.a[0], 1);
});

test("levels rise with what is cleared, and every fifth brings a wave", () => {
  const s = play({ kind: "keys", next: keysSource("qwerty"), wpm: 60, seed: 5, maxMinutes: 1 });
  assert.ok(s.level > 3);
  const t = createRain({ kind: "keys", next: fixed("A", "B", "C", "D"), random: rng(2), level: 4 });
  let waved = false;
  for (let i = 0; i < 20000 && !waved; i++) {
    step(t, 10);
    const d = lowest(t);
    if (d && i % 10 === 0) waved = type(t, d.text[d.typed]).some((e) => e.type === "wave");
  }
  assert.ok(waved);
  assert.equal(t.level, 5);
});

test("words cleared in a row without a wrong key are a streak, shouted about at 5, 10, 20, ...", () => {
  assert.deepEqual([4, 5, 6, 10, 20, 30, 50, 75, 100, 149, 150, 200].map(streakTier), [0, 1, 0, 2, 3, 4, 5, 6, 7, 0, 8, 8]);
  assert.deepEqual([0, 4, 5, 9, 10, 15, 100, 125, 150].map(streakMeter), [
    { heat: 0, next: 5, fill: 0 },
    { heat: 0, next: 5, fill: 0.8 },
    { heat: 1, next: 10, fill: 0 },
    { heat: 1, next: 10, fill: 0.8 },
    { heat: 2, next: 20, fill: 0 },
    { heat: 2, next: 20, fill: 0.5 },
    { heat: 7, next: 150, fill: 0 },
    { heat: 7, next: 150, fill: 0.5 },
    { heat: 8, next: 200, fill: 0 },
  ]);
  const s = game(fixed("ab"), { zen: true });
  const word = () => {
    until(s, (x) => x.drops.length > 0);
    return [...type(s, "a"), ...type(s, "b")];
  };
  let events = [];
  for (let i = 0; i < 4; i++) events.push(...word());
  assert.equal(s.words, 4);
  assert.ok(!events.some((e) => e.type === "streak"));
  assert.deepEqual(word().at(-1), { type: "streak", words: 5, tier: 1 });
  for (let i = 0; i < 4; i++) assert.ok(!word().some((e) => e.type === "streak"));
  assert.deepEqual(word().at(-1), { type: "streak", words: 10, tier: 2 });
  // one wrong key and it starts again; the longest one is remembered
  until(s, (x) => x.drops.length > 0);
  type(s, "x");
  assert.deepEqual([s.words, s.maxWords], [0, 10]);
  word();
  assert.deepEqual([s.words, s.maxWords], [1, 10]);
  assert.equal(summary(s, { mode: "words", variant: "en", layout: "qwerty", at: 1 }).maxWords, 10);
  // so does a word that lands
  until(s, () => false, 60000);
  assert.equal(s.words, 0);
  // single keys are no words: their streak is the streak of keys
  const k = game(fixed("a"), { kind: "keys", zen: true });
  for (let i = 0; i < 6; i++) {
    until(k, (x) => x.drops.length > 0);
    assert.ok(!type(k, "a").some((e) => e.type === "streak"));
  }
  assert.deepEqual([k.words, k.combo], [0, 6]);
});
