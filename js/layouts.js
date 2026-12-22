// Keyboard layouts. The game matches the characters the browser reports, so a layout is only
// needed to know which keys are on which row (the order new keys are introduced in) and to
// draw the keyboard on the results screen.

export const LAYOUTS = {
  qwerty: { name: "QWERTY", rows: ["qwertyuiop", "asdfghjkl;", "zxcvbnm,./"] },
  "qwerty-no": { name: "QWERTY (Norsk)", rows: ["qwertyuiopå", "asdfghjkløæ", "zxcvbnm,.-"] },
  qwertz: { name: "QWERTZ", rows: ["qwertzuiopü", "asdfghjklöä", "yxcvbnm,.-"] },
  azerty: { name: "AZERTY", rows: ["azertyuiop", "qsdfghjklm", "wxcvbn,;:!"] },
  dvorak: { name: "Dvorak", rows: ["',.pyfgcrl", "aoeuidhtns", ";qjkxbmwvz"] },
  colemak: { name: "Colemak", rows: ["qwfpgjluy;", "arstdhneio", "zxcvbkm,./"] },
  "colemak-dh": { name: "Colemak-DH", rows: ["qwfpbjluy;", "arstgmneio", "zxcdvkh,./"] },
  workman: { name: "Workman", rows: ["qdrwbjfup;", "ashtgyneoi", "zxmcvkl,./"] },
};

export const DEFAULT_LAYOUT = "qwerty";

const isLetter = (c) => c.toLowerCase() !== c.toUpperCase();
const letters = (row) => [...row].filter(isLetter);

export const DIGITS = [..."1234567890"];
export const PUNCTUATION = [...".,;:'\"!?-"];
export const SYMBOLS = [..."()[]{}<>=+*/\\|&%$#@_~^`"];

/**
 * The key sets of the "keys" rain, easiest first. Each stage has every key of the ones before it
 * (`all`) and the ones that are new (`fresh`), which fall more often.
 */
export function stages(layoutId) {
  const layout = LAYOUTS[layoutId] ?? LAYOUTS[DEFAULT_LAYOUT];
  const [top, home, bottom] = layout.rows.map(letters);
  // The eight keys the fingers rest on: the first four and the last four of the home row.
  const row = [...layout.rows[1]];
  const resting = [...row.slice(0, 4), ...row.slice(6, 10)].filter(isLetter);
  const sets = [
    { id: "resting", fresh: resting },
    { id: "home", fresh: home.filter((c) => !resting.includes(c)) },
    { id: "top", fresh: top },
    { id: "bottom", fresh: bottom },
    { id: "letters", fresh: [] },
    { id: "digits", fresh: DIGITS },
    { id: "punctuation", fresh: PUNCTUATION },
    { id: "symbols", fresh: SYMBOLS, cs: true },
  ];
  const out = [];
  let all = [];
  for (const s of sets) {
    all = [...new Set([...all, ...s.fresh])];
    out.push({ id: s.id, all, fresh: s.fresh.length ? s.fresh : all, cs: !!s.cs });
  }
  return out;
}

export const LEVELS_PER_STAGE = 2;

export function stageAt(layoutId, level) {
  const list = stages(layoutId);
  return list[Math.min(list.length - 1, Math.floor((level - 1) / LEVELS_PER_STAGE))];
}
