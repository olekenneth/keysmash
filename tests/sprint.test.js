import test from "node:test";
import assert from "node:assert/strict";
import { createSprint, sprintType, sprintStep, sprintWpm, sprintRawWpm, sprintAccuracy, correctChars, sprintSummary } from "../js/sprint.js";

const typeAll = (s, text) => {
  for (const ch of text) sprintType(s, ch === "\n" ? "Enter" : ch === "\b" ? "Backspace" : ch);
};

test("the clock starts with the first key and ends the sprint", () => {
  const s = createSprint({ text: "hello world", durationMs: 1000 });
  sprintStep(s, 5000);
  assert.equal(s.time, 0);
  typeAll(s, "h");
  assert.deepEqual(sprintStep(s, 400), []);
  assert.deepEqual(sprintStep(s, 700), [{ type: "over" }]);
  assert.equal(s.time, 1000);
  assert.deepEqual(sprintType(s, "e"), []);
});

test("a wrong character is shown as typed, and Backspace takes it back", () => {
  const s = createSprint({ text: "cat", durationMs: 60000 });
  typeAll(s, "cx");
  assert.deepEqual(s.state.slice(0, 2), ["ok", "bad"]);
  assert.equal(s.wrong[1], "x");
  assert.equal(s.pos, 2);
  typeAll(s, "\b");
  assert.equal(s.pos, 1);
  assert.equal(s.state[1], undefined);
  typeAll(s, "at");
  assert.ok(s.over);
  assert.equal(correctChars(s), 3);
  assert.equal(s.misses, 1);
  assert.equal(sprintAccuracy(s), 3 / 4);
});

test("an error left in does not count as typed; raw speed counts every key", () => {
  const s = createSprint({ text: "abcdefghij", durationMs: 60000 });
  typeAll(s, "abcdx");
  s.time = 60000;
  assert.equal(sprintWpm(s), 4 / 5);
  assert.equal(sprintRawWpm(s), 1);
});

test("Enter ends a line and the indentation of the next one is filled in", () => {
  const s = createSprint({ text: "if x:\n    y = 1\nz", durationMs: 60000 });
  typeAll(s, "if x:");
  assert.equal(s.chars[s.pos], "\n");
  typeAll(s, "\n");
  assert.equal(s.chars[s.pos], "y");
  assert.deepEqual(s.state.slice(6, 10), ["auto", "auto", "auto", "auto"]);
  // Backspace from the start of the line goes back to the line break, over the indentation.
  typeAll(s, "\b");
  assert.equal(s.pos, 5);
  // Indenting by hand out of habit is not counted against you.
  typeAll(s, "\n    y = 1\nz");
  assert.ok(s.over);
  assert.equal(s.misses, 0);
  // The space inside the line was typed; only the leading ones were filled in.
  assert.equal(s.state.filter((x) => x === "auto").length, 4);
});

test("after a run of wrong characters the cursor stops", () => {
  const s = createSprint({ text: "a".repeat(40), durationMs: 60000 });
  typeAll(s, "x".repeat(20));
  assert.equal(s.pos, 8);
  assert.equal(s.misses, 20);
});

test("more text is fetched before the end", () => {
  let asked = 0;
  const s = createSprint({ text: "ab", durationMs: 60000, more: () => (asked++ < 3 ? " cd" : "") });
  typeAll(s, "ab cd");
  assert.ok(asked >= 1);
  assert.equal(s.over, false);
});

test("the summary has the shape the history and the API share", () => {
  const s = createSprint({ text: "hi there", durationMs: 60000 });
  typeAll(s, "hi th");
  s.time = 30000;
  const run = sprintSummary(s, { mode: "sprint", variant: "en:60", layout: "qwerty", at: 5 });
  assert.equal(run.chars, 5);
  assert.equal(run.wpm, 2);
  assert.equal(run.accuracy, 1);
  assert.deepEqual(run.keys["\u2423"].slice(0, 2), [1, 0]);
  assert.ok(Object.keys(run.keys).every((k) => k.length <= 2));
});

test("words typed without a wrong key are a streak; a corrected word breaks it", () => {
  const s = createSprint({ text: "aa bb cc dd ee ff gg hh", durationMs: 60000 });
  const events = [];
  for (const ch of "aa bb cc dd ") events.push(...sprintType(s, ch));
  assert.equal(s.words, 4);
  assert.ok(!events.some((e) => e.type === "streak"));
  typeAll(s, "ee");
  assert.deepEqual(sprintType(s, " ").at(-1), { type: "streak", words: 5, tier: 1 });
  // a wrong key ends it at once, and the word it was in does not count even when it is put right
  typeAll(s, "fx");
  assert.deepEqual([s.words, s.maxWords], [0, 5]);
  typeAll(s, "\bf ");
  assert.equal(s.words, 0);
  typeAll(s, "gg ");
  assert.equal(s.words, 1);
  assert.equal(sprintSummary(s, { mode: "sprint", variant: "en:60", layout: "qwerty", at: 1 }).maxWords, 5);
  // the end of a line ends a word too, and the indentation after it is no word
  const c = createSprint({ text: "if x:\n  y\nz", durationMs: 60000 });
  typeAll(c, "if x:\ny\n");
  assert.equal(c.words, 3);
});
