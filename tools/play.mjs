#!/usr/bin/env node
// Plays Keysmash in a terminal, without a browser: the same rules (js/engine.js, js/sprint.js)
// and the same text picture as `keysmash.text()` on the page. For checking the game from a
// script or by a language model.
//
//   node tools/play.mjs --mode words --wpm 50 --error 0.03 --seed 1     a simulated player; prints a frame now and then and the result
//   node tools/play.mjs --mode keys --interactive                      commands on stdin, one per line:
//        type <text>    step <ms>    text    state    quit              (in "type", \n is Enter and \b is Backspace)
//
// Options: --mode keys|words|code|sprint|codesprint  --seed N  --level N  --zen  --seconds N
//          --words en|nb  --code javascript|python|rust|go  --layout qwerty|...  --every <seconds between frames>  --max <minutes>
import readline from "node:readline";
import { createRain, step, type, release, lowest, rng, summary } from "../js/engine.js";
import { createSprint, sprintType, sprintStep, sprintSummary } from "../js/sprint.js";
import { keysSource, wordsSource, codeSource, sprintWords, sprintCode } from "../js/content.js";
import { WORDS } from "../js/data/words.js";
import { CODE } from "../js/data/code.js";
import { rainText, sprintText } from "../js/text.js";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);

const mode = opt("mode", "keys");
const seed = Number(opt("seed", 1));
const layout = opt("layout", "qwerty");
const words = WORDS[opt("words", "en")] ?? WORDS.en;
const code = CODE[opt("code", "javascript")] ?? CODE.javascript;
const seconds = Number(opt("seconds", 60));
const random = rng(seed);

let rain = null;
let sprint = null;
const common = { random, cols: 30, level: Number(opt("level", 1)), zen: flag("zen") };
if (mode === "keys") rain = createRain({ kind: "keys", next: keysSource(layout), ...common });
else if (mode === "words") rain = createRain({ kind: "words", next: wordsSource(words), ...common });
else if (mode === "code") rain = createRain({ kind: "code", next: codeSource(code.tokens), ...common });
else if (mode === "sprint") sprint = createSprint({ text: sprintWords(words, random), more: () => ` ${sprintWords(words, random)}`, durationMs: seconds * 1000 });
else if (mode === "codesprint") sprint = createSprint({ text: sprintCode(code.snippets, random), more: () => `\n${sprintCode(code.snippets, random)}`, durationMs: seconds * 1000 });
else {
  console.error(`unknown mode: ${mode}`);
  process.exit(2);
}

const s = rain ?? sprint;
const meta = { mode, variant: opt("words", opt("code", layout)), layout, at: 0 };
const text = () => (rain ? rainText(rain) : sprintText(sprint));
const result = () => (rain ? summary(rain, meta) : sprintSummary(sprint, meta));
const advance = (ms) => {
  for (let left = ms; left > 0 && !s.over; left -= 10) rain ? step(rain, Math.min(10, left)) : sprintStep(sprint, Math.min(10, left));
};
const press = (ch) => {
  if (rain) {
    if (ch === "\b") release(rain);
    else if (ch !== "\n") type(rain, ch);
  } else sprintType(sprint, ch === "\n" ? "Enter" : ch === "\b" ? "Backspace" : ch);
};

if (flag("interactive")) {
  console.log(text());
  const rl = readline.createInterface({ input: process.stdin });
  for await (const line of rl) {
    const [cmd, ...rest] = line.split(" ");
    const arg = rest.join(" ");
    if (cmd === "quit") break;
    if (cmd === "type") for (const ch of arg.replaceAll("\\n", "\n").replaceAll("\\b", "\b")) press(ch);
    else if (cmd === "step") advance(Number(arg) || 0);
    else if (cmd === "state") {
      console.log(JSON.stringify(rain ? { ...rain, next: undefined, random: undefined, tune: undefined } : { ...sprint, chars: undefined, state: undefined, wrong: undefined, more: undefined, upcoming: sprint.chars.slice(sprint.pos, sprint.pos + 80).join("") }));
      continue;
    } else if (cmd !== "text") {
      console.log("commands: type <text> | step <ms> | text | state | quit");
      continue;
    }
    console.log(text());
    if (s.over) break;
  }
  console.log(JSON.stringify(result()));
} else {
  const speed = Number(opt("wpm", 40));
  const errorRate = Number(opt("error", 0.03));
  const every = Number(opt("every", 30)) * 1000;
  const max = Number(opt("max", 30)) * 60000;
  const perKey = 60000 / (speed * 5);
  let nextFrame = 0;
  while (!s.over && s.time < max) {
    if (s.time >= nextFrame || (sprint && !sprint.started && nextFrame === 0)) {
      console.log(`${text()}\n`);
      nextFrame += every;
    }
    advance(perKey);
    let next = null;
    if (rain) {
      const d = rain.target !== null ? rain.drops.find((x) => x.id === rain.target) : lowest(rain);
      next = d ? d.text[d.typed] : null;
    } else next = sprint.chars[sprint.pos] ?? null;
    if (next !== null) press(random() < errorRate ? "§" : next);
  }
  console.log(`${text()}\n`);
  console.log(JSON.stringify({ ...result(), keys: undefined }));
}
