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
