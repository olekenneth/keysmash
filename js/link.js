// Addresses for the screens of the game, and for a duel: a link to the very same run (the same seed gives the same
// text) with the score to beat in it. Everything is in the part of the address after "#", which is never sent to a
// server. Pure, like the rules.
//
//   #top/sprint:en:60     a top list
//   #stats   #plus        the statistics, the account
//   #play/sprint:en:60    a mode with its options, ready to play (the keys are those of the top lists)
//   #duel?m=sprint:en:60&s=123&p=612&w=64&n=Anna    a duel: list, seed, points and WPM to beat, who (optional)
//
// A duel is offered where the seed alone decides the text: the typing tests. In the rain, what falls next also
// depends on how wide the board is and how fast the player clears it, so two players would not get the same run.

import { boardKey } from "./top.js";

const whole = (v, min, max) => (/^\d{1,10}$/.test(String(v ?? "")) && Number(v) >= min && Number(v) <= max ? Number(v) : null);

/** The mode and the options of `keysmash.start` that a list's key stands for, or null: "sprint:nb:60" is a sprint in Norwegian for 60 seconds. */
export function playOptions(key) {
  const [mode, what, seconds] = String(key ?? "").split(":");
  if (!boardKey(mode, String(key).slice(mode.length + 1))) return null;
  const options =
    mode === "keys" ? { layout: what }
    : mode === "words" ? { words: what }
    : mode === "code" ? { code: what }
    : mode === "sprint" ? { words: what, seconds: Number(seconds) }
    : mode === "codesprint" ? { code: what, seconds: Number(seconds) }
    : { day: what };
  return { mode, options };
}

/** Can a run on this list be a duel? Only where two players get the very same text. */
export const duelOk = (board) => ["sprint", "codesprint", "daily"].includes(String(board ?? "").split(":")[0]) && !!playOptions(board);

/** The address of a duel. `d`: `{ board, seed, score, wpm, name? }`. */
export function duelLink(d) {
  const q = new URLSearchParams({ m: d.board, s: String(d.seed >>> 0), p: String(Math.round(d.score)), w: String(Math.round(d.wpm)) });
  if (d.name) q.set("n", d.name);
  return `#duel?${q}`;
}

/** The duel in an address, checked: `{ board, mode, options, seed, score, wpm, name }`, or null when it is not one. */
export function parseDuel(hash) {
  const [path, query = ""] = String(hash ?? "").replace(/^#/, "").split("?");
  if (path !== "duel") return null;
  const q = new URLSearchParams(query);
  const play = duelOk(q.get("m")) ? playOptions(q.get("m")) : null;
  const seed = whole(q.get("s"), 0, 0xffffffff);
  const score = whole(q.get("p"), 0, 1e9);
  const wpm = whole(q.get("w"), 0, 1000);
  if (!play || seed === null || score === null || wpm === null) return null;
  const name = /^[\p{L}\p{N}_-]{1,16}$/u.test(q.get("n") ?? "") ? q.get("n") : null;
  return { board: q.get("m"), ...play, seed, score, wpm, name };
}

/** What an address after "#" asks for: `{ screen, arg }` with the screen's name and what follows the first "/". */
export function parseLink(hash) {
  const [path] = String(hash ?? "").replace(/^#/, "").split("?");
  const at = path.indexOf("/");
  let arg = at < 0 ? "" : path.slice(at + 1);
  try {
    arg = decodeURIComponent(arg);
  } catch {
    // An address somebody wrote by hand: taken as it stands.
  }
  return { screen: at < 0 ? path : path.slice(0, at), arg };
}
