// The game as plain text: what a person sees on the canvas, drawn with characters. Used by the
// command-line player (tools/play.mjs) and by `keysmash.text()` in the browser, so a program (or
// a language model) can play and check the game without looking at pixels. Pure.

import { lowest, wpm, accuracy, multiplier } from "./engine.js";
import { sprintWpm, sprintAccuracy } from "./sprint.js";

const pct = (x) => `${Math.round(x * 100)}%`;

/**
 * The rain as a grid of `rows` lines. A drop is drawn at its place; the characters already typed
 * are shown as "·". Below the grid: one line per drop, lowest first, with what is left to type.
 */
export function rainText(s, rows = 16) {
  const grid = Array.from({ length: rows }, () => Array(s.cols).fill(" "));
  const low = lowest(s);
  for (const d of [...s.drops].sort((a, b) => a.y - b.y)) {
    const r = Math.min(rows - 1, Math.max(0, Math.floor(d.y * rows)));
    [...d.text].forEach((c, i) => {
      if (d.x + i < s.cols) grid[r][d.x + i] = i < d.typed ? "·" : c === " " ? "␣" : c;
    });
  }
  const lines = [
    `score ${s.score}  level ${s.level}  lives ${s.zen ? "-" : s.lives}  streak ${s.combo} (x${multiplier(s.combo)})${s.kind === "keys" ? "" : `  words ${s.words}`}  ${wpm(s).toFixed(1)} wpm  ${pct(accuracy(s))}  ${(s.time / 1000).toFixed(1)} s${s.over ? "  GAME OVER" : ""}`,
    `+${"-".repeat(s.cols)}+`,
    ...grid.map((r) => `|${r.join("")}|`),
    `+${"=".repeat(s.cols)}+`,
  ];
  const queue = [...s.drops].sort((a, b) => b.y - a.y);
  for (const d of queue) {
    const marks = [d === low ? "lowest" : "", d.id === s.target ? "target" : "", d.gold ? "gold" : ""].filter(Boolean).join(", ");
    lines.push(`  ${JSON.stringify(d.text.slice(d.typed))} at ${pct(d.y)}${d.typed ? ` (typed ${d.typed} of ${d.text.length})` : ""}${marks ? ` [${marks}]` : ""}`);
  }
  if (queue.length === 0) lines.push("  (nothing falling)");
  return lines.join("\n");
}

/** The sprint: the status line, then the text around the cursor with "[x]" on what is next. */
export function sprintText(s, around = 60) {
  const left = Math.max(0, (s.durationMs - s.time) / 1000);
  const show = (c) => (c === "\n" ? "⏎\n" : c);
  const from = Math.max(0, s.pos - around);
  let before = "";
  for (let i = from; i < s.pos; i++) before += s.state[i] === "bad" ? `{${show(s.wrong[i] ?? "?")}}` : show(s.chars[i]);
  const next = s.pos < s.chars.length ? `[${s.chars[s.pos] === "\n" ? "⏎" : s.chars[s.pos]}]` : "";
  const after = s.chars
    .slice(s.pos + 1, s.pos + 1 + around)
    .map(show)
    .join("");
  return [
    `${sprintWpm(s).toFixed(1)} wpm  ${pct(sprintAccuracy(s))}  words ${s.words}  ${left.toFixed(1)} s left  ${s.started ? "" : "(the clock starts with the first key)"}${s.over ? "  FINISHED" : ""}`,
    `${before}${next}${after}`,
    `next: ${s.pos < s.chars.length ? JSON.stringify(s.chars[s.pos] === "\n" ? "Enter" : s.chars[s.pos]) : "nothing"}`,
  ].join("\n");
}
