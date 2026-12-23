// What the browser remembers: settings, the last runs, per-key totals and personal bests.
// Everything is in localStorage under "keysmash.*"; nothing leaves the device from here.

import { mergeKeys, bestKey, isBest } from "./stats.js";
import { DEFAULT_LAYOUT, LAYOUTS } from "./layouts.js";

const PREFIX = "keysmash.";
const MAX_RUNS = 100;

export const DEFAULTS = {
  layout: DEFAULT_LAYOUT,
  ui: "en", // language of the menus: "en" | "nb"
  words: "en", // language of the words: "en" | "nb"
  code: "javascript",
  theme: "arcade",
  volume: 0.5,
  muted: false,
  startLevel: 1,
  sprintSeconds: 60,
  zen: false,
  keyboard: true, // the keyboard drawn under the board
  hints: true, // light up the next key on it
};

/** @param {Storage} [storage] another storage for the tests */
export function createStore(storage) {
  const mem = new Map();
  const backing = storage ?? {
    getItem: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return mem.get(k) ?? null;
      }
    },
    setItem: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        mem.set(k, v); // private mode or a full disk: remember for this visit only
      }
    },
  };
  const read = (name, fallback) => {
    try {
      const raw = backing.getItem(PREFIX + name);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  };
  const write = (name, value) => backing.setItem(PREFIX + name, JSON.stringify(value));

  const settings = { ...DEFAULTS, ...read("settings", {}) };
  if (!LAYOUTS[settings.layout]) settings.layout = DEFAULT_LAYOUT;

  return {
    settings,
    set(key, value) {
      settings[key] = value;
      write("settings", settings);
    },
    runs: () => read("runs", []),
    keys: (layout) => read(`keys.${layout}`, {}),
    best: (run) => read("best", {})[bestKey(run)] ?? null,
    bests: () => read("best", {}),
    /**
     * Stores a finished run. Returns whether it was a personal best, and the best before it. With `best: false` the
     * run is remembered but cannot be a best: it was played on a text that was known beforehand (a duel).
     */
    addRun(run, { best: counts = true } = {}) {
      const { keys, ...light } = run;
      const runs = read("runs", []);
      runs.unshift(light);
      write("runs", runs.slice(0, MAX_RUNS));
      write(`keys.${run.layout}`, mergeKeys(read(`keys.${run.layout}`, {}), keys));
      const best = read("best", {});
      const previous = best[bestKey(run)] ?? null;
      const record = counts && isBest(run, previous);
      if (record) {
        best[bestKey(run)] = light;
        write("best", best);
      }
      return { record, previous };
    },
    flag: (name) => read(`flag.${name}`, false),
    setFlag: (name, value) => write(`flag.${name}`, value),
    clear() {
      for (const name of ["runs", "best", ...Object.keys(LAYOUTS).map((l) => `keys.${l}`)]) write(name, name === "runs" ? [] : {});
    },
  };
}
