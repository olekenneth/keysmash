// The top lists: which list a finished run belongs on. Pure, like the rules; the server decides the same way
// (worker/crates/core/src/top.rs) and has the last word.

import { LAYOUTS } from "./layouts.js";
import { WORDS } from "./data/words.js";
import { CODE } from "./data/code.js";

export const TOP_SECONDS = [15, 30, 60, 120];

const timed = (variant, list) => {
  const [what, seconds, more] = variant.split(":");
  return more === undefined && Object.hasOwn(list, what) && TOP_SECONDS.some((n) => String(n) === seconds);
};

/**
 * The key of the list a mode and variant belong on, or null. Only what everybody can play alike has a list: not
 * practice (":zen"), not the weak keys and not the player's own texts.
 */
export function boardKey(mode, variant) {
  const v = String(variant ?? "");
  const ok =
    mode === "keys" ? Object.hasOwn(LAYOUTS, v)
    : mode === "words" ? Object.hasOwn(WORDS, v)
    : mode === "code" ? Object.hasOwn(CODE, v)
    : mode === "sprint" ? timed(v, WORDS)
    : mode === "codesprint" ? timed(v, CODE)
    : mode === "daily" ? /^\d{4}-\d{2}-\d{2}$/.test(v)
    : false;
  return ok ? `${mode}:${v}` : null;
}

/** The list a finished run belongs on, or null. */
export const boardOf = (run) => (run && run.chars > 0 ? boardKey(run.mode, run.variant) : null);

/** A nickname as the server takes it: 3 to 16 letters, digits, "_" and "-". */
export const nickOk = (nick) => /^[\p{L}\p{N}_-]{3,16}$/u.test(String(nick ?? "").trim());

/**
 * Puts `entry` into `rows` (the top of a list, best first). With `rank`, the server's word, it goes there; without
 * one it goes behind everybody who has its score or more, as a result that came now would. `complete` says the rows
 * are the whole list. Returns the rows renumbered, the entry's place, and `inside: false` when the place is below
 * the rows that were given (then `rank` is the server's, or null when nobody knows).
 */
export function place(rows, entry, { rank = null, complete = true } = {}) {
  const lower = (s) => String(s).toLowerCase();
  const others = rows.filter((r) => lower(r.nick) !== lower(entry.nick));
  let at = rank !== null ? rank - 1 : others.findIndex((r) => r.score < entry.score);
  if (at < 0 && complete) at = others.length;
  if (at < 0 || at > others.length) return { rows: others.map((r, i) => ({ ...r, rank: i + 1 })), rank, inside: false };
  const merged = [...others.slice(0, at), { ...entry, me: true }, ...others.slice(at)].map((r, i) => ({ ...r, rank: i + 1 }));
  return { rows: merged, rank: at + 1, inside: true };
}

/**
 * The few rows to show after a run: the top of the list, and the player with a neighbour on each side when that is
 * further down. `{ gap: true }` stands for the rows left out.
 */
export function miniList(placed, entry, size = 5) {
  const { rows, inside, rank } = placed;
  if (!inside) return [...rows.slice(0, 3), { gap: true }, { ...entry, me: true, rank }];
  if (rank <= size) return rows.slice(0, size);
  return [...rows.slice(0, 3), { gap: true }, ...rows.slice(rank - 2, rank + 1)];
}
