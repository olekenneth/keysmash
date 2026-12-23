import test from "node:test";
import assert from "node:assert/strict";
import { rng } from "../js/engine.js";
import { keysSource, wordsSource, codeSource, weakSource, packSource, sprintWords, sprintCode, sprintPack } from "../js/content.js";
import { LAYOUTS, stages, stageAt } from "../js/layouts.js";
import { WORDS } from "../js/data/words.js";
import { CODE } from "../js/data/code.js";
import { mergeKeys, keyTable, weakKeys, heat, isBest } from "../js/stats.js";
import { boardKey, boardOf, nickOk, place, miniList } from "../js/top.js";
import { createStore } from "../js/store.js";
import { playOptions, duelLink, duelOk, parseDuel, parseLink } from "../js/link.js";
import { rainText, sprintText } from "../js/text.js";
import { createRain, step, type } from "../js/engine.js";
import { createSprint, sprintType } from "../js/sprint.js";
import { STRINGS } from "../js/i18n.js";
import { dailySeed, today } from "../js/api.js";

const draw = (next, level, n = 300, seed = 1) => {
  const r = rng(seed);
  return Array.from({ length: n }, () => next(level, r));
};

test("every layout has three rows of the same keys, and starts on the home row", () => {
  for (const [id, l] of Object.entries(LAYOUTS)) {
    assert.equal(l.rows.length, 3, id);
    const st = stages(id);
    assert.equal(st.length, 8);
    assert.ok(st[0].all.every((c) => l.rows[1].includes(c)), `${id}: first stage is on the home row`);
    assert.ok(st[0].all.length >= 6, id);
    for (let i = 1; i < st.length; i++) assert.ok(st[i].all.length >= st[i - 1].all.length);
    assert.ok(st[4].all.length >= 26, `${id}: all letters by stage 5`);
  }
  assert.ok("abcdefghijklmnopqrstuvwxyz".split("").every((c) => stages("qwerty")[4].all.includes(c)));
  assert.equal(stageAt("qwerty", 1).id, "resting");
  assert.equal(stageAt("qwerty", 99).id, "symbols");
});

test("keys start with the home row in capitals and end exact, symbols included", () => {
  const early = draw(keysSource("qwerty"), 1);
  assert.ok(early.every((d) => "ASDFJKL".includes(d.text) && d.cs === false));
  const late = draw(keysSource("qwerty"), 40, 2000);
  assert.ok(late.every((d) => d.cs === true && d.text.length === 1));
  assert.ok(late.some((d) => d.text === "{") && late.some((d) => /[a-z]/.test(d.text)) && late.some((d) => /[A-Z]/.test(d.text)));
});

test("words get longer with the level", () => {
  const avg = (level) => draw(wordsSource(WORDS.en), level).reduce((n, d) => n + d.text.length, 0) / 300;
  assert.ok(draw(wordsSource(WORDS.en), 1).every((d) => d.text.length <= 3));
  assert.ok(avg(20) > avg(1) + 2);
  assert.ok(draw(wordsSource(WORDS.nb), 30).some((d) => /[æøå]/.test(d.text)));
});

test("the word and code lists are usable", () => {
  for (const [lang, list] of Object.entries(WORDS)) {
    assert.ok(list.length > 300, lang);
    assert.ok(list.every((w) => /^\p{Ll}+$/u.test(w)), `${lang}: lowercase letters only`);
  }
  for (const [id, lang] of Object.entries(CODE)) {
    assert.ok(lang.tokens.length > 50, id);
    assert.ok(lang.tokens.every((tok) => tok.length > 0 && tok.length <= 20 && !tok.includes("\u2423")), id);
    assert.ok(lang.snippets.length >= 5, id);
    // What a formatter would leave: no trailing whitespace, no padding inside round brackets.
    for (const sn of lang.snippets) {
      assert.ok(!/[ \t]+$/m.test(sn), `${id}: trailing whitespace`);
      assert.ok(!/\( | \)/.test(sn), `${id}: padded brackets in ${JSON.stringify(sn)}`);
    }
  }
  assert.ok(draw(codeSource(CODE.rust.tokens), 1).every((d) => d.cs === true));
});

test("weak-key practice is made of the weak keys", () => {
  const items = draw(weakSource(WORDS.en, ["q", "z", ";"]), 6, 400);
  assert.ok(items.every((d) => /[qz;]/i.test(d.text)));
  assert.ok(items.some((d) => d.text.length > 1));
  assert.ok(items.some((d) => d.text === ";" && d.cs === true));
});

test("own texts become rain or sprint text", () => {
  assert.ok(draw(packSource("alfa  beta\ngamma", "words"), 1).every((d) => ["alfa", "beta", "gamma"].includes(d.text)));
  assert.equal(sprintPack("one\n  two   three ", "text", rng(1)), "one two three");
  assert.equal(sprintPack("a {  \r\n  b\n}\n", "code", rng(1)), "a {\n  b\n}");
  assert.equal(sprintWords(WORDS.en, rng(3), 50).split(" ").length, 50);
  assert.equal(sprintWords(WORDS.en, rng(3)), sprintWords(WORDS.en, rng(3)));
  const all = sprintCode(CODE.go.snippets, rng(2));
  for (const sn of CODE.go.snippets) assert.ok(all.includes(sn));
});

test("key statistics find the keys worth practising", () => {
  const total = mergeKeys({}, { a: [50, 0, 5000], b: [50, 0, 10000], c: [50, 0, 10000], q: [10, 10, 1000], z: [20, 0, 8000], x: [1, 1, 100] });
  mergeKeys(total, { a: [50, 0, 5000] });
  assert.deepEqual(total.a, { hits: 100, misses: 0, ms: 10000 });
  const table = keyTable(total);
  assert.equal(table[0].key, "q");
  assert.equal(table.find((r) => r.key === "x"), undefined);
  assert.deepEqual(weakKeys(total), ["q", "z"]);
  const h = heat(total);
  assert.equal(h.a, 0);
  assert.ok(h.q >= h.z && h.z > h.a && h.q <= 1);
  assert.ok(isBest({ score: 2 }, { score: 1 }) && isBest({ score: 1 }, null) && !isBest({ score: 1 }, { score: 1 }));
});

test("the store keeps settings, runs, key totals and bests", () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const store = createStore(storage);
  assert.equal(store.settings.layout, "qwerty");
  store.set("layout", "dvorak");
  const run = { mode: "keys", variant: "dvorak", layout: "dvorak", score: 10, wpm: 20, accuracy: 1, level: 2, chars: 5, at: 1, keys: { a: [5, 1, 900] } };
  assert.deepEqual(store.addRun(run), { record: true, previous: null });
  assert.equal(store.addRun({ ...run, score: 5 }).record, false);
  assert.equal(store.addRun({ ...run, score: 50 }).previous.score, 10);
  const again = createStore(storage);
  assert.equal(again.settings.layout, "dvorak");
  assert.equal(again.runs().length, 3);
  assert.equal(again.runs()[0].keys, undefined);
  assert.deepEqual(again.keys("dvorak").a, { hits: 15, misses: 3, ms: 2700 });
  assert.equal(again.best(run).score, 50);
  again.clear();
  assert.equal(again.runs().length, 0);
  assert.equal(again.best(run), null);
  // a run on a text that was known beforehand (a duel) is remembered, but is no best
  assert.deepEqual(again.addRun({ ...run, score: 99 }, { best: false }), { record: false, previous: null });
  assert.deepEqual([again.runs().length, again.best(run)], [1, null]);
  // Settings saved for a layout that no longer exists fall back.
  data.set("keysmash.settings", JSON.stringify({ layout: "gone" }));
  assert.equal(createStore(storage).settings.layout, "qwerty");
});

test("the text picture shows what to type", () => {
  const s = createRain({ kind: "words", next: () => ({ text: "cat", cs: false }), random: rng(1), cols: 20 });
  for (let i = 0; i < 100; i++) step(s, 10);
  type(s, "c");
  const out = rainText(s);
  assert.match(out, /score \d+ {2}level 1 {2}lives 3/);
  assert.match(out, /\|.*·at.*\|/);
  assert.match(out, /"at" at \d+% \(typed 1 of 3\) \[lowest, target\]/);
  const sp = createSprint({ text: "ab\ncd", durationMs: 60000 });
  sprintType(sp, "a");
  sprintType(sp, "x");
  assert.match(sprintText(sp), /a\{x\}\[⏎\]cd/);
  assert.match(sprintText(sp), /next: "Enter"/);
});

test("both languages have every string", () => {
  assert.deepEqual(Object.keys(STRINGS.nb).sort(), Object.keys(STRINGS.en).sort());
});

test("the day's seed is the same for everyone", () => {
  assert.equal(dailySeed("2026-12-22"), dailySeed("2026-12-22"));
  // The server must give the same number (worker/crates/core/tests/api/data.rs has the same check).
  assert.equal(dailySeed("2026-12-15"), 0xfa01ed9d);
  assert.notEqual(dailySeed("2026-12-22"), dailySeed("2026-12-23"));
  assert.equal(today(Date.UTC(2026, 11, 22, 23, 59)), "2026-12-22");
});

test("only what everybody plays alike has a top list", () => {
  for (const [mode, variant] of [["keys", "qwerty-no"], ["words", "nb"], ["code", "rust"], ["sprint", "nb:120"], ["codesprint", "go:15"], ["daily", "2026-12-15"]]) {
    assert.equal(boardKey(mode, variant), `${mode}:${variant}`);
  }
  // The server refuses the same ones (worker/crates/core/tests/api/top.rs).
  for (const [mode, variant] of [["words", "en:zen"], ["weak", "qwerty"], ["pack", "text:My secret notes"], ["sprint", "en:45"], ["sprint", "en:060"], ["sprint", "javascript:60"], ["sprint", "en:60:x"], ["codesprint", "en:60"], ["daily", "today"], ["keys", "en"], ["keys", "toString"], ["nope", "en"]]) {
    assert.equal(boardKey(mode, variant), null, `${mode} ${variant}`);
  }
  assert.equal(boardOf({ mode: "words", variant: "en", chars: 12 }), "words:en");
  assert.equal(boardOf({ mode: "words", variant: "en", chars: 0 }), null);
  assert.ok(["abc", "Ole-Kenneth_1", "Blåbærsyltetøy", " padded "].every(nickOk));
  assert.ok(!["", "ab", "12345678901234567", "a b c", "<b>x</b>", "a.b.c"].some(nickOk));
});

test("a result is placed on a list behind those who have its score, and the few rows around it are shown", () => {
  const rows = [90, 80, 80, 70, 60, 50, 40, 30].map((score, i) => ({ rank: i + 1, nick: `p${i + 1}`, score }));
  const me = { nick: "You", score: 80 };
  let p = place(rows, me);
  assert.deepEqual([p.rank, p.inside, p.rows.length], [4, true, 9]);
  assert.deepEqual(p.rows.slice(2, 5).map((r) => [r.rank, r.nick, !!r.me]), [[3, "p3", false], [4, "You", true], [5, "p4", false]]);
  assert.deepEqual(miniList(p, me).map((r) => r.nick), ["p1", "p2", "p3", "You", "p4"]);
  // further down: the top three, a gap, and a neighbour on each side
  p = place(rows, { nick: "You", score: 45 });
  assert.equal(p.rank, 7);
  assert.deepEqual(miniList(p, me).map((r) => (r.gap ? "…" : `${r.rank} ${r.nick}`)), ["1 p1", "2 p2", "3 p3", "…", "6 p6", "7 You", "8 p7"]);
  // last of a whole list, and below the part of a longer one that was read
  assert.deepEqual([place(rows, { nick: "You", score: 1 }).rank, place([], me).rank], [9, 1]);
  p = place(rows, { nick: "You", score: 1 }, { complete: false });
  assert.deepEqual([p.rank, p.inside], [null, false]);
  assert.deepEqual(miniList(p, { nick: "You", score: 1 }).map((r) => (r.gap ? "…" : `${r.rank} ${r.nick}`)), ["1 p1", "2 p2", "3 p3", "…", "null You"]);
  // the server's word on the place wins, and the player's old row is not shown twice
  p = place(rows, { nick: "P5", score: 85 }, { rank: 2 });
  assert.deepEqual(p.rows.slice(0, 3).map((r) => `${r.rank} ${r.nick}`), ["1 p1", "2 P5", "3 p2"]);
  assert.equal(p.rows.length, 8);
  p = place(rows, { nick: "p5", score: 5 }, { rank: 61, complete: false });
  assert.deepEqual([p.rank, p.inside, p.rows.length], [61, false, 7]);
});

test("an address leads to a screen, a mode with its options, or a duel", () => {
  assert.deepEqual(parseLink("#top/sprint:en:60"), { screen: "top", arg: "sprint:en:60" });
  assert.deepEqual(parseLink("#top/sprint%3Aen%3A60"), { screen: "top", arg: "sprint:en:60" });
  assert.deepEqual([parseLink("#stats"), parseLink(""), parseLink("#duel?m=x")], [{ screen: "stats", arg: "" }, { screen: "", arg: "" }, { screen: "duel", arg: "" }]);
  assert.deepEqual(playOptions("sprint:nb:60"), { mode: "sprint", options: { words: "nb", seconds: 60 } });
  assert.deepEqual(playOptions("codesprint:rust:15"), { mode: "codesprint", options: { code: "rust", seconds: 15 } });
  assert.deepEqual([playOptions("keys:dvorak").options, playOptions("words:en").options, playOptions("code:go").options], [{ layout: "dvorak" }, { words: "en" }, { code: "go" }]);
  assert.deepEqual(playOptions("daily:2026-12-23"), { mode: "daily", options: { day: "2026-12-23" } });
  assert.deepEqual(["pack:text:x", "words:en:zen", "sprint:en:45", "weak:qwerty", "", undefined].map(playOptions), [null, null, null, null, null, null]);

  const link = duelLink({ board: "sprint:nb:60", seed: 4000000000, score: 612.4, wpm: 64.3, name: "Blåbær_1" });
  assert.equal(link, "#duel?m=sprint%3Anb%3A60&s=4000000000&p=612&w=64&n=Bl%C3%A5b%C3%A6r_1");
  assert.deepEqual(parseDuel(link), { board: "sprint:nb:60", mode: "sprint", options: { words: "nb", seconds: 60 }, seed: 4000000000, score: 612, wpm: 64, name: "Blåbær_1" });
  // only where the seed alone decides the text: in the rain two players would not get the same run
  assert.deepEqual(["sprint:en:60", "codesprint:go:30", "daily:2026-12-23", "words:en", "keys:qwerty", "code:rust", "pack:text:x", ""].map(duelOk), [true, true, true, false, false, false, false, false]);
  assert.equal(parseDuel(duelLink({ board: "words:en", seed: 7, score: 9000, wpm: 51, name: null })), null);
  // what is not a duel, and a name that is more than a name
  for (const bad of ["#duel", "#duel?m=pack:text:x&s=1&p=1&w=1", "#duel?m=sprint:en:60&s=-1&p=1&w=1", "#duel?m=sprint:en:60&s=1&p=1e3&w=1", "#duel?m=sprint:en:60&s=1&p=1", "#duel?m=sprint:en:60&s=99999999999&p=1&w=1", "#top/words:en"]) {
    assert.equal(parseDuel(bad), null, bad);
  }
  assert.equal(parseDuel("#duel?m=sprint:en:60&s=1&p=1&w=1&n=%3Cb%3Ex%3C%2Fb%3E").name, null);
  assert.equal(parseDuel("#duel?m=sprint:en:60&s=1&p=1&w=1&n=a+b").name, null);
});
