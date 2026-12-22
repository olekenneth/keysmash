// A simulated player for the tests: types the lowest drop at a steady speed, with a given share of wrong keys.
import { createRain, step, type, lowest, rng } from "../js/engine.js";

export function play({ kind, next, wpm, errorRate = 0, seed = 1, level = 1, maxMinutes = 30, zen = false }) {
  const random = rng(seed);
  const s = createRain({ kind, next, random, level, zen, cols: 30 });
  const perKey = 60000 / (wpm * 5);
  let untilKey = perKey;
  const dt = 10;
  while (!s.over && s.time < maxMinutes * 60000) {
    step(s, dt);
    untilKey -= dt;
    if (untilKey <= 0) {
      untilKey += perKey;
      const d = s.target !== null ? s.drops.find((x) => x.id === s.target) : lowest(s);
      if (d) type(s, random() < errorRate ? "\u0000" : d.text[d.typed]);
    }
  }
  return s;
}
