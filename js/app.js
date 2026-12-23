// Keysmash: https://github.com/olekenneth/keysmash (GPLv3, see LICENSE).
//
// This file is the page: menus, the game loop, results, statistics and the account. The rules are
// in engine.js (rain) and sprint.js (typing test); both are pure and tested in tests/.
//
// For programs and language models there is `window.keysmash` (see the end of this file and
// AGENTS.md): start a mode, type, move the clock and read the screen as text, without pixels.

import { createRain, step, type as rainType, release, lowest, rng, wpm, accuracy, multiplier, levelNeed, summary, streakMeter, START_LIVES } from "./engine.js";
import { createSprint, sprintType, sprintStep, sprintWpm, sprintAccuracy, sprintSummary } from "./sprint.js";
import { keysSource, wordsSource, codeSource, weakSource, packSource, sprintWords, sprintCode, sprintPack } from "./content.js";
import { LAYOUTS, DIGITS } from "./layouts.js";
import { WORDS } from "./data/words.js";
import { CODE, DEFAULT_CODE } from "./data/code.js";
import { weakKeys, heat, mergeKeys } from "./stats.js";
import { createStore } from "./store.js";
import { createAudio } from "./audio.js";
import { createRenderer, THEMES, DEFAULT_THEME } from "./render.js";
import { rainText, sprintText } from "./text.js";
import { api, dailySeed, today } from "./api.js";
import { t, setLang, getLang, translate } from "./i18n.js";
import { PLUS, TOP_AFTER_RUN } from "./config.js";
import { boardKey, boardOf, nickOk, place, miniList } from "./top.js";
import { playOptions, duelLink, duelOk, parseDuel, parseLink } from "./link.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const params = new URLSearchParams(location.search);
// What the address asked for when the page was opened: a screen, a mode or a duel (link.js). Read before anything is shown.
const landing = location.hash;

// ?test=1: the clock stands still until keysmash.step(ms) moves it, and there is no sound.
const TEST = params.has("test");

const store = createStore();
const audio = createAudio();
const renderer = createRenderer($("rain"));

const MODES = [
  { id: "keys", type: "rain" },
  { id: "words", type: "rain" },
  { id: "code", type: "rain" },
  { id: "sprint", type: "sprint" },
  { id: "codesprint", type: "sprint" },
  { id: "daily", type: "sprint" },
  { id: "weak", type: "rain", plus: true },
  { id: "pack", type: "either", plus: true },
];

const game = {
  screen: "home",
  phase: "idle", // idle | ready | running | paused | over
  mode: null,
  opts: null,
  meta: null,
  rain: null,
  sprint: null,
  last: null, // { run, record, previous } of the latest finished run
};

let me = { available: false, user: null, plus: "off" };
let daily = null; // { day, seed, streak?, best?, done? }
let cloudKeys = null; // per-key totals from the account (Plus), for the current layout
let editingPack = null;
let challenge = null; // the duel in the address, while it is offered on its own screen (link.js: parseDuel)
let top = { board: null, rows: [], total: 0, me: null, would: null, mine: null, state: "idle" }; // the top list on the screen; state: idle | loading | ok | error

// Old links: ?theme=matrix still chooses the theme. A theme that no longer exists becomes the default.
if (params.has("theme") && THEMES[params.get("theme")]) store.set("theme", params.get("theme"));
if (!THEMES[store.settings.theme]) store.settings.theme = DEFAULT_THEME;
if (params.has("preview")) store.setFlag("preview", params.get("preview") !== "0");
if (!store.flag("langChosen") && (navigator.language ?? "").toLowerCase().match(/^(nb|nn|no)\b/)) {
  store.settings.ui = "nb";
  store.settings.words = "nb";
}

const hasPlus = () => !!me.user?.plus;

/**
 * Counts something that happened, for the visit statistics (Umami, loaded in index.html; absent when it is blocked).
 * Only names and round numbers: never what was typed, and nothing about the account.
 */
function track(name, data) {
  try {
    if (!TEST) globalThis.umami?.track(name, data);
  } catch {
    // Statistics must never get in the way of the game.
  }
}
const band = (n, step) => Math.floor(n / step) * step;
/** Is the account side shown? While Plus is in preview, only to those who opened the site with ?preview=1. */
const accountsShown = () => PLUS === "on" || (PLUS === "preview" && store.flag("preview"));

// ---------------------------------------------------------------- screens

function show(screen) {
  game.screen = screen;
  document.body.dataset.screen = screen;
  for (const el of document.querySelectorAll(".screen")) el.hidden = el.id !== screen;
  if (screen !== "play") $("kb").blur();
  if (screen === "home") renderHome();
  syncAddress();
}

/** The part of the address after "#" that leads back to what is on the screen now. */
function addressOf() {
  if (game.screen === "top" && top.board) return `#top/${top.board}`;
  if (game.screen === "stats" || game.screen === "plus") return `#${game.screen}`;
  if (game.screen === "duel" && challenge) return duelLink(challenge);
  if (game.screen === "play" || game.screen === "results") {
    if (game.opts?.duel) return duelLink(game.opts.duel);
    const key = boardKey(game.mode, game.meta?.variant);
    return key ? `#play/${key}` : "";
  }
  return "";
}

/** Keeps the address in step with the screen, so that what is copied from the address bar is a link to it. */
function syncAddress() {
  const want = location.pathname + location.search + addressOf();
  if (want !== location.pathname + location.search + location.hash) history.replaceState(null, "", want);
}

/** Goes where the address says: a top list, the statistics, a mode ready to play, or a duel. Returns whether it led anywhere. */
function openLink(hash = location.hash) {
  const { screen, arg } = parseLink(hash);
  if (screen === "top" && accountsShown()) showTop(asBoard(arg));
  else if (screen === "stats") showStats();
  else if (screen === "plus" && accountsShown()) showPlus();
  else if (screen === "play" && playOptions(arg)) begin(playOptions(arg).mode, playOptions(arg).options);
  else if (screen === "duel") showDuel(parseDuel(hash));
  else return false;
  return true;
}

let toastTimer = 0;
function toast(text, ms = 3500) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), ms);
}

function applyTheme() {
  const theme = renderer.setTheme(store.settings.theme);
  const root = document.documentElement.style;
  for (const k of ["bg", "bg2", "text", "dim", "panel", "line", "accent", "danger", "gold", "ink"]) root.setProperty(`--${k}`, theme[k]);
  theme.fingers.forEach((c, i) => root.setProperty(`--f${i}`, c));
  theme.glow.forEach((c, i) => root.setProperty(`--glow${i}`, c));
  root.setProperty("color-scheme", theme.dark ? "dark" : "light");
  document.querySelector('meta[name="theme-color"]').content = theme.bg;
}

function applySound() {
  audio.setVolume(store.settings.volume);
  audio.setMuted(store.settings.muted || TEST);
  const on = !store.settings.muted;
  $("sound-btn").textContent = on ? "♪" : "♪̸";
  $("sound-btn").title = t(on ? "btn.sound.on" : "btn.sound.off");
  $("sound-btn").setAttribute("aria-label", t(on ? "btn.sound.on" : "btn.sound.off"));
  $("sound-btn").setAttribute("aria-pressed", String(!on));
  $("sound-btn").style.opacity = on ? "1" : "0.5";
}

function applyLang() {
  setLang(store.settings.ui);
  document.documentElement.lang = getLang();
  translate(document);
  $("lang-btn").textContent = getLang() === "en" ? "NO" : "EN";
  applySound();
  renderOptions();
  renderAccountBar();
  if (game.screen === "home") renderHome();
  if (game.screen === "top") showTop(top.board);
}

function visibleModes() {
  return MODES.filter((m) => !m.plus || accountsShown());
}

function renderHome() {
  // The best run of each mode, whatever the language or layout it was played in.
  const best = {};
  for (const r of Object.values(store.bests())) if (!r.variant.endsWith(":zen") && (!best[r.mode] || r.score > best[r.mode].score)) best[r.mode] = r;
  $("modes").innerHTML = visibleModes()
    .map((m, i) => {
      const b = best[m.id];
      const record = b ? `<small>★ ${Math.round(b.wpm)} ${esc(t("hud.wpm"))}${b.level ? ` · ${esc(t("hud.level")).toLowerCase()} ${b.level}` : ""}</small>` : "";
      const extra = record + (m.id === "daily" && daily?.done ? `<em>✓ ${esc(t("daily.done"))}</em>` : m.plus && !hasPlus() ? `<em>Plus</em>` : "");
      return `<button type="button" class="mode${m.plus ? " plus" : ""}" data-mode="${m.id}" style="--c:var(--f${i % 8});--n:${i}"><kbd>${i + 1}</kbd><strong>${esc(t(`mode.${m.id}`))}</strong><span>${esc(t(`mode.${m.id}.d`))}</span>${extra}</button>`;
    })
    .join("");
  $("streak").hidden = !(daily?.streak > 0);
  if (daily?.streak > 0) $("streak").textContent = `🔥 ${t("daily.streak", { n: daily.streak })}`;
}

function options(select, list, value) {
  select.innerHTML = list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === String(value) ? " selected" : ""}>${esc(label)}</option>`).join("");
}

function renderOptions() {
  const s = store.settings;
  options($("opt-layout"), Object.entries(LAYOUTS).map(([id, l]) => [id, l.name]), s.layout);
  options($("opt-words"), [["en", t("lang.en")], ["nb", t("lang.nb")]], s.words);
  options($("opt-code"), Object.entries(CODE).map(([id, c]) => [id, c.name]), s.code);
  options($("opt-level"), [1, 5, 10, 15, 20, 25].map((n) => [n, String(n)]), s.startLevel);
  options($("opt-seconds"), [15, 30, 60, 120].map((n) => [n, t("seconds", { n })]), s.sprintSeconds);
  options($("opt-theme"), Object.entries(THEMES).map(([id, th]) => [id, th.name]), s.theme);
  options($("pack-kind"), ["words", "text", "code"].map((k) => [k, t(`packs.kind.${k}`)]), $("pack-kind").value || "text");
  $("opt-volume").value = s.volume;
  $("opt-zen").checked = s.zen;
  $("opt-keyboard").checked = s.keyboard;
  $("opt-hints").checked = s.hints;
}

function renderAccountBar() {
  const shown = accountsShown();
  $("plus-btn").hidden = !shown || hasPlus();
  $("account-btn").hidden = !shown;
  $("top-btn").hidden = !shown;
  $("account-btn").textContent = me.user ? t("btn.account") : t("btn.login");
}

// ---------------------------------------------------------------- starting a run

function newSeed() {
  if (params.has("seed")) return Number(params.get("seed")) >>> 0;
  return (Date.now() ^ Math.floor(Math.random() * 2 ** 32)) >>> 0;
}

/** Builds the run for a mode. Returns null (with a message shown) when it cannot be played. */
function build(modeId, o) {
  const s = store.settings;
  const seed = (o.seed ?? newSeed()) >>> 0;
  const layout = LAYOUTS[o.layout] ? o.layout : s.layout;
  const meta = { mode: modeId, layout, seed, variant: "" };
  const seconds = o.seconds ?? s.sprintSeconds;
  const lang = WORDS[o.words ?? s.words] ? (o.words ?? s.words) : "en";
  const code = CODE[o.code ?? s.code] ? (o.code ?? s.code) : DEFAULT_CODE;
  let random = rng(seed);
  let rain = null;
  let sprint = null;
  switch (modeId) {
    case "keys":
      rain = { kind: "keys", next: keysSource(layout) };
      meta.variant = layout;
      break;
    case "words":
      rain = { kind: "words", next: wordsSource(WORDS[lang]) };
      meta.variant = lang;
      break;
    case "code":
      rain = { kind: "code", next: codeSource(CODE[code].tokens) };
      meta.variant = code;
      break;
    case "weak": {
      const weak = (o.weak ?? weakKeys(mergeKeys(mergeKeys({}, store.keys(s.layout)), cloudKeys ?? {}))).filter((k) => k !== "␣" && k !== "⏎");
      if (weak.length < 2) {
        toast(t("weak.none"));
        return null;
      }
      rain = { kind: "words", next: weakSource(WORDS[lang], weak) };
      meta.variant = s.layout;
      meta.weak = weak;
      break;
    }
    case "sprint":
      sprint = { text: sprintWords(WORDS[lang], random), more: () => ` ${sprintWords(WORDS[lang], random)}`, durationMs: seconds * 1000 };
      meta.variant = `${lang}:${seconds}`;
      break;
    case "codesprint":
      sprint = { text: sprintCode(CODE[code].snippets, random), more: () => `\n${sprintCode(CODE[code].snippets, random)}`, durationMs: seconds * 1000 };
      meta.variant = `${code}:${seconds}`;
      break;
    case "daily": {
      // The same text for everyone that day: English words, 60 seconds, the day's seed.
      const day = daily?.day ?? today();
      meta.seed = daily?.seed ?? dailySeed(day);
      random = rng(meta.seed);
      sprint = { text: sprintWords(WORDS.en, random, 400), durationMs: 60000 };
      meta.variant = day;
      break;
    }
    case "pack": {
      const pack = o.pack;
      if (!pack?.content) return null;
      if (pack.kind === "words") rain = { kind: "words", next: packSource(pack.content, pack.kind) };
      else {
        const text = sprintPack(pack.content, pack.kind, random);
        sprint = { text, more: () => (pack.kind === "code" ? "\n" : " ") + text, durationMs: seconds * 1000 };
      }
      meta.variant = `${pack.kind}:${String(pack.name ?? "").slice(0, 30)}`;
      break;
    }
    default:
      return null;
  }
  if (rain) {
    rain.zen = o.zen ?? s.zen;
    rain.level = Math.max(1, Math.floor(o.level ?? s.startLevel));
    rain.random = random;
    if (rain.zen) meta.variant += ":zen";
  }
  return { meta, rain, sprint };
}

function begin(modeId, o = {}) {
  const built = build(modeId, o);
  if (!built) return false;
  game.mode = modeId;
  game.opts = o;
  game.meta = built.meta;
  game.last = null;
  lastShout = null;
  lastWords = 0;
  $("shout").hidden = true;
  $("stage").classList.remove("go", "beat", "broke", "held");
  store.setFlag("lastMode", modeId === "pack" ? "keys" : modeId);
  track("start", { mode: modeId, zen: !!built.rain?.zen });
  show("play");
  $("sprint").hidden = !built.sprint;
  renderer.reset();
  renderer.setLayout(built.meta.layout);
  game.rain = built.rain ? createRain({ ...built.rain, cols: 24 }) : null;
  game.sprint = built.sprint ? createSprint(built.sprint) : null;
  buildHud(); // before the board is measured: the HUD takes its share of the height
  const cols = fit();
  if (game.rain) game.rain.cols = cols;
  if (game.sprint) {
    // A sprint starts with the first key, so there is nothing to wait for.
    game.phase = "running";
    $("overlay").hidden = true;
    renderSprint();
  } else {
    game.phase = "ready";
    overlay(t("ready"), t("ready.start"), false);
  }
  hud();
  focusKeyboard();
  return true;
}

function overlay(title, text, buttons) {
  $("overlay-title").textContent = title;
  $("overlay-text").textContent = text;
  $("overlay").querySelector(".row").hidden = !buttons;
  $("overlay").hidden = false;
}

function go() {
  if (game.phase !== "ready" && game.phase !== "paused") return;
  audio.unlock();
  game.phase = "running";
  $("stage").classList.remove("held");
  $("overlay").hidden = true;
  focusKeyboard();
}

function pause() {
  if (game.phase !== "running") return;
  game.phase = "paused";
  $("stage").classList.add("held");
  overlay(t("paused"), t("paused.resume"), true);
}

function quit() {
  // A practice run has no end of its own: leaving it is how it is finished.
  const typed = game.rain ? game.rain.hits : (game.sprint?.hits ?? 0);
  if (game.rain?.zen && typed > 0 && game.phase !== "over") {
    game.phase = "running";
    finish();
    return;
  }
  game.phase = "idle";
  show("home");
}

function fit() {
  const stage = $("stage");
  // A touch device has its own keyboard on the screen already.
  const keyboard = store.settings.keyboard && !matchMedia("(pointer: coarse)").matches;
  const cols = renderer.resize(stage.clientWidth, stage.clientHeight, { keyboard });
  stage.style.setProperty("--kb", `${renderer.keyboardHeight}px`);
  return cols;
}

/** The key to light up on the keyboard: what the lowest drop (or the sprint) wants next. */
function hint() {
  if (!store.settings.hints || game.phase !== "running") return null;
  if (game.rain) {
    const d = game.rain.target !== null ? game.rain.drops.find((x) => x.id === game.rain.target) : lowest(game.rain);
    return d ? d.text[d.typed] : null;
  }
  const next = game.sprint?.chars[game.sprint.pos];
  return next && next !== "\n" ? next : null;
}

function focusKeyboard() {
  // Only touch devices need the hidden input; with it focused on a desktop, some key presses would be doubled.
  if (matchMedia("(pointer: coarse)").matches) $("kb").focus({ preventScroll: true });
}

// ---------------------------------------------------------------- playing

function sound(events) {
  const combo = game.rain?.combo ?? game.sprint?.combo ?? 0;
  for (const e of events) {
    if (e.type === "hit") {
      if (!events.some((x) => x.type === "clear")) audio.hit(combo);
    } else if (e.type === "clear") audio.clear(combo);
    else if (e.type === "word") {
      // Notes that climb towards the next length of the streak.
      const m = streakMeter(e.words);
      audio.word(Math.min(4, m.heat) + Math.round(m.fill * 8));
    } else if (e.type === "miss") audio.miss();
    else if (e.type === "life") audio.life();
    else if (e.type === "level") audio.level();
    else if (e.type === "wave") audio.wave();
    else if (e.type === "bomb") audio.bomb();
  }
}

let shoutTimer = 0;
let lastShout = null; // { words, tier, text }: the latest streak of flawless words that was shouted about

/**
 * A streak of flawless words reached one of its lengths: a small line of praise at the very top of the board, a
 * flare along the edges and a riff. Nothing in the middle, where the player is reading.
 */
function shout(e) {
  const tier = Math.min(7, e.tier);
  const word = t(`shout.${tier}`);
  lastShout = { words: e.words, tier: e.tier, text: word };
  $("shout-pre").textContent = "★".repeat(Math.min(5, tier));
  $("shout-word").textContent = word;
  $("shout-sub").textContent = t("shout.words", { n: e.words });
  const box = $("shout");
  box.hidden = false;
  // Again from the start, also when the last one is still on the screen.
  for (const el of [box, $("stage"), hudEls.words?.parentElement].filter(Boolean)) {
    el.classList.remove("go");
    void el.offsetWidth;
    el.classList.add("go");
  }
  // It leaves by the clock on the wall, whether or not anything moved (reduced motion shows it standing still).
  clearTimeout(shoutTimer);
  shoutTimer = setTimeout(() => (box.hidden = true), 1900);
  if (tier >= 3) audio.record();
  else audio.bomb();
}

let lastWords = 0;
let lastBeat = -1000; // by the clock on the wall: the edges never flash more than about three times a second

/** Starts one of the stage's short effects again from its beginning. */
function kick(name) {
  const stage = $("stage");
  stage.classList.remove(name);
  void stage.offsetWidth;
  stage.classList.add(name);
}

/**
 * The streak of flawless words as light at the edges of the board: bars that fill towards the next length, lanes of
 * light that run faster for each length passed, flames from the corners when it is hot, a beat for every word, and a
 * red crack when it breaks. All of it at the rim: the middle, where the player reads, is left alone.
 */
function meter() {
  const s = game.rain ?? game.sprint;
  const on = !!s && !(game.rain && game.rain.kind === "keys");
  const words = on ? s.words : 0;
  const m = streakMeter(words);
  const stage = $("stage");
  const heat = String(Math.min(6, m.heat));
  if (stage.dataset.heat !== heat) stage.dataset.heat = heat;
  const fill = (on ? m.fill : 0).toFixed(3);
  if (stage.style.getPropertyValue("--fill") !== fill) stage.style.setProperty("--fill", fill);
  if (words > lastWords && performance.now() - lastBeat >= 350) {
    lastBeat = performance.now();
    kick("beat");
  }
  else if (words === 0 && lastWords >= 5 && game.phase === "running") {
    kick("broke");
    audio.broke();
  }
  lastWords = words;
  const badge = $("hud-heat");
  if (badge) {
    const text = m.heat > 0 ? `🔥${m.heat}` : "";
    if (badge.textContent !== text) badge.textContent = text;
  }
  return m;
}

function handle(events) {
  if (events.length === 0) return;
  sound(events);
  for (const e of events) if (e.type === "streak") shout(e);
  if (game.rain) renderer.react(events);
  if (events.some((e) => e.type === "over")) finish();
}

/** Moves the game clock. Called by the frame loop, and by keysmash.step() in test mode. */
function advance(ms) {
  let left = ms;
  while (left > 0 && game.phase === "running") {
    const d = Math.min(16, left);
    left -= d;
    handle(game.rain ? step(game.rain, d) : sprintStep(game.sprint, d));
  }
  hud();
}

/** One typed key: a single character, "Enter" or "Backspace". */
function press(key) {
  if (game.screen !== "play") return;
  if (game.phase === "ready" || game.phase === "paused") {
    if (key === " " || key === "Enter") go();
    return;
  }
  if (game.phase !== "running") return;
  audio.unlock();
  if (game.rain) {
    if (key === "Backspace") release(game.rain);
    else if (key !== "Enter") handle(rainType(game.rain, key));
  } else {
    if (key.length === 1) renderer.press(key);
    handle(sprintType(game.sprint, key));
    renderSprint();
  }
  hud();
}

let hudEls = {};
function buildHud() {
  const fields = game.rain ? ["score", "level", ...(game.rain.zen ? [] : ["lives"]), "streak", ...(game.rain.kind === "keys" ? [] : ["words"]), "wpm", "acc"] : ["time", "wpm", "acc", "streak", "words"];
  $("hud").innerHTML = fields.map((f) => `<span class="${f}">${esc(t(`hud.${f}`))}<b id="hud-${f}"></b>${f === "words" ? '<em id="hud-heat"></em>' : ""}</span>`).join("");
  hudEls = Object.fromEntries(fields.map((f) => [f, $(`hud-${f}`)]));
  $("progress").hidden = !game.rain || game.rain.zen;
}

function hud() {
  const set = (k, v, pop = false) => {
    const el = hudEls[k];
    if (!el || el.textContent === v) return;
    el.textContent = v;
    if (pop && v !== "0") {
      // A number that just grew jumps.
      el.classList.remove("bump");
      void el.offsetWidth;
      el.classList.add("bump");
    }
  };
  const s0 = game.rain ?? game.sprint;
  const m = meter();
  if (s0) {
    set("words", String(s0.words), true);
    hudEls.words?.parentElement.classList.toggle("hot", m.heat > 0);
  }
  if (game.rain) {
    const s = game.rain;
    set("score", String(s.score));
    set("level", String(s.level), true);
    set("lives", "♥".repeat(Math.max(0, s.lives)) + "♡".repeat(Math.max(0, START_LIVES - s.lives)));
    set("streak", `${s.combo} ×${multiplier(s.combo)}`);
    hudEls.streak?.parentElement.classList.toggle("hot", s.combo >= 10);
    set("wpm", String(Math.round(wpm(s))));
    set("acc", `${Math.round(accuracy(s) * 100)}%`);
    $("progress").firstElementChild.style.width = `${Math.min(100, (100 * s.progress) / levelNeed(s))}%`;
  } else if (game.sprint) {
    const s = game.sprint;
    set("time", `${Math.ceil((s.durationMs - s.time) / 1000)}`);
    set("wpm", String(s.time < 2000 ? 0 : Math.round(sprintWpm(s)))); // the first keys alone would read as hundreds
    set("acc", `${Math.round(sprintAccuracy(s) * 100)}%`);
    set("streak", String(s.combo));
  }
}

function renderSprint() {
  const s = game.sprint;
  const end = Math.min(s.chars.length, s.pos + 700);
  let html = "";
  let cls = null;
  let buf = "";
  const flush = () => {
    if (buf) html += cls ? `<span class="${cls}">${buf}</span>` : buf;
    buf = "";
  };
  for (let i = 0; i < end; i++) {
    const c = i === s.pos ? "cur" : (s.state[i] ?? "");
    if (c !== cls) {
      flush();
      cls = c;
    }
    const shown = s.state[i] === "bad" && s.chars[i] !== "\n" ? (s.wrong[i] === " " ? "␣" : (s.wrong[i] ?? "?")) : s.chars[i];
    buf += shown === "\n" ? `<span class="nl">⏎</span>\n` : esc(shown);
  }
  flush();
  const box = $("sprint-text");
  box.innerHTML = html;
  $("sprint-hint").hidden = s.started;
  const cur = box.querySelector(".cur");
  if (cur) {
    // Whole lines only, with the line being typed as the second one shown.
    const line = parseFloat(getComputedStyle(box).lineHeight) || cur.offsetHeight;
    box.scrollTop = Math.max(0, Math.round((cur.offsetTop - line) / line) * line);
  }
}

// ---------------------------------------------------------------- finishing

function finish() {
  if (game.phase === "over") return;
  game.phase = "over";
  const meta = { ...game.meta, at: Date.now() };
  const run = game.rain ? summary(game.rain, meta) : sprintSummary(game.sprint, meta);
  let record = false;
  let previous = store.best(run);
  // A duel can be played again and again on the same text: it is no personal best.
  if (run.chars > 0) ({ record, previous } = store.addRun(run, { best: !game.opts?.duel }));
  game.last = { run, record, previous };
  if (run.chars > 0) track("finish", { mode: run.mode, level: run.level, wpm: band(run.wpm, 10), accuracy: band(run.accuracy * 100, 5), seconds: band(run.durationMs / 1000, 30) });
  if (run.chars > 0 && hasPlus()) {
    const { mode, variant, layout, durationMs, score, wpm: speed, accuracy: acc, level, chars, at, keys } = run;
    api.saveRun({ mode, variant, layout, durationMs, score, wpm: speed, accuracy: acc, level, chars, at, keys }).catch(() => {});
    if (game.mode === "daily" && daily && !daily.done) {
      api
        .saveDaily({ day: game.meta.variant, score, wpm: speed, accuracy: acc })
        .then((r) => {
          daily = { ...daily, ...r };
          renderHome();
        })
        .catch(() => {});
    }
  }
  if (game.mode === "daily" && daily) daily.done = true;
  // A duel is played on a text that is known beforehand: it is between the two, and stays off the lists.
  const board = accountsShown() && !game.opts?.duel ? boardOf(run) : null;
  if (board) {
    // The run goes to its list when the player is on the lists, and the top of the list is shown with the result.
    const last = game.last;
    const saved = myNick() ? sendTop(run).then((r) => (r.board ? r : null), () => null) : Promise.resolve(null);
    const list = TOP_AFTER_RUN ? topOf(board).catch(() => null) : Promise.resolve(null);
    last.board = { board, state: "loading" };
    Promise.all([list, saved]).then(([list, r]) => {
      last.top = r;
      last.board = standing(board, list, run, r);
      if (game.last === last && game.screen === "results") paintBoard(true);
    });
  }
  const duel = game.opts?.duel;
  if (duel && run.chars > 0) game.last.duel = { ...duel, mine: run.score, outcome: run.score > duel.score ? "won" : run.score < duel.score ? "lost" : "draw" };
  if ((record && previous) || game.last.duel?.outcome === "won") audio.record();
  else audio.over();
  if (TEST) showResults();
  else setTimeout(showResults, game.rain ? 900 : 350);
}

const modeName = (run) => t(`mode.${run.mode}`) + (run.variant.endsWith(":zen") ? ` (${t("opt.zen").split(" (")[0]})` : "");

function tiles(el, list) {
  el.innerHTML = list.map(([label, value]) => `<div class="tile"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join("");
}

function keyboard(el, layoutId, keys) {
  const h = heat(keys);
  const rows = [DIGITS.join(""), ...(LAYOUTS[layoutId] ?? LAYOUTS.qwerty).rows];
  el.innerHTML = rows
    .map((row) => `<div>${[...row].map((c) => (h[c] === undefined ? `<i>${esc(c)}</i>` : `<i data-heat style="--heat:${h[c].toFixed(2)}" title="${esc(keyTitle(keys[c]))}">${esc(c)}</i>`)).join("")}</div>`)
    .join("");
}

function keyTitle(v) {
  if (!v) return "";
  const [hits, misses, ms] = Array.isArray(v) ? v : [v.hits, v.misses, v.ms];
  return `${hits} ✓  ${misses} ✗${hits ? `  ${Math.round(ms / hits)} ms` : ""}`;
}

const asTotals = (runKeys) => mergeKeys({}, runKeys);
const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function showResults() {
  const { run, record, previous } = game.last;
  $("res-title").textContent = game.sprint ? (game.sprint.time >= game.sprint.durationMs ? t("res.time") : t("res.done")) : game.rain?.zen ? t("res.done") : t("res.over");
  $("res-best").hidden = !(record && run.chars > 0);
  $("res-best").textContent = `★ ${t("res.best")}`;
  const duel = game.last.duel;
  $("res-duel").hidden = !duel;
  if (duel) {
    $("res-duel").dataset.outcome = duel.outcome;
    $("res-duel").textContent = `⚔ ${t(`duel.${duel.outcome}${duel.name ? "Name" : ""}`, { name: duel.name ?? "", mine: duel.mine, theirs: duel.score })}`;
  }
  $("duel-btn").hidden = !duelOk(boardOf(run));
  $("duel-btn").textContent = t(duel ? "duel.rematch" : "duel.challenge");
  const list = [
    [t("hud.score"), String(run.score)],
    [t("hud.wpm"), String(Math.round(run.wpm))],
    [t("hud.acc"), `${Math.round(run.accuracy * 100)}%`],
  ];
  if (game.rain && !game.rain.zen) list.push([t("hud.level"), String(run.level)]);
  if (run.rawWpm !== undefined) list.push([t("res.raw"), String(Math.round(run.rawWpm))]);
  if (run.maxWords !== undefined && game.rain?.kind !== "keys") list.push([t("res.words"), String(run.maxWords)]);
  list.push([t("res.combo"), String(run.maxCombo)], [t("res.chars"), String(run.chars)], [t("hud.time"), clock(run.durationMs)]);
  tiles($("res-tiles"), list);
  countUp($("res-tiles").querySelector("b"), run.score);
  $("res-prev").textContent = previous && !record ? t("res.prev", { score: previous.score, wpm: Math.round(previous.wpm) }) : "";
  const totals = asTotals(run.keys);
  const weak = weakKeys(totals, 6, 2);
  $("res-weak").textContent = weak.length ? weak.map((k) => k.toUpperCase()).join("  ") : t("res.none");
  keyboard($("res-keyboard"), run.layout, totals);
  const up = $("res-upsell");
  up.hidden = !(accountsShown() && !hasPlus());
  if (!up.hidden) up.innerHTML = `${esc(t("plus.f2"))} <button type="button" class="pill" data-go="plus">Plus</button>`;
  $("copy-btn").textContent = t("btn.copy");
  paintBoard(false);
  show("results");
}

const lbRow = (r, i) =>
  r.gap
    ? `<p class="lb-gap" style="--i:${i}">…</p>`
    : `<p class="lb-row${r.me ? " me" : ""}${r.preview ? " preview" : ""}" style="--i:${i}"><b>${r.rank ?? "–"}</b> <span>${esc(r.nick)}${r.plus ? ' <i class="badge">Plus</i>' : ""}</span> <strong>${r.score}</strong> <small>${Math.round(r.wpm)} ${esc(t("hud.wpm"))}</small></p>`;

/** The top of the run's list on the results screen. `fresh`: it just arrived, so it comes in with a bang. */
function paintBoard(fresh) {
  const b = game.last?.board;
  const box = $("res-board");
  box.hidden = !b || b.state === "none";
  if (box.hidden) return;
  $("res-board-title").textContent = `${t("top.one")} · ${boardName(b.board)}`;
  const ready = b.state === "ok";
  box.classList.toggle("loading", !ready);
  $("res-board-list").classList.toggle("smash", ready && fresh);
  $("res-board-list").style.setProperty("--n", String(ready ? b.rows.length : 0));
  $("res-board-list").innerHTML = ready ? b.rows.map(lbRow).join("") : "";
  $("res-board-note").textContent = ready ? b.note : "";
  const cta = $("res-board-cta");
  cta.hidden = !ready || !b.cta;
  if (b.cta) cta.textContent = t(b.cta === "login" ? "top.ctaLogin" : "top.ctaNick");
  // The bang is heard when the player's row lands.
  if (ready && fresh && !TEST && b.rows.some((r) => r.me) && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    setTimeout(() => game.last?.board === b && game.screen === "results" && audio.bomb(), b.rows.length * 90 + 520);
  }
}

/** The score runs up to what it is, for the eye; a program reading the page (test mode) gets the number at once. */
function countUp(el, to) {
  if (!el || TEST || to <= 0 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const start = performance.now();
  const tick = (now) => {
    const k = Math.min(1, (now - start) / 700);
    el.textContent = String(Math.round(to * (1 - (1 - k) ** 3)));
    if (k < 1 && el.isConnected) requestAnimationFrame(tick);
  };
  el.textContent = "0";
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- duels

/** A duel that came in a link: who challenges, on what, and the score to beat. */
function showDuel(d) {
  if (!d) {
    toast(t("duel.bad"));
    return show("home");
  }
  // The day's challenge is that day's only.
  if (d.mode === "daily" && d.options.day !== (daily?.day ?? today())) {
    toast(t("duel.expired"));
    return show("home");
  }
  challenge = d;
  $("duel-who").textContent = d.name ? t("duel.fromName", { name: d.name }) : t("duel.from");
  $("duel-what").textContent = boardName(d.board);
  tiles($("duel-tiles"), [
    [t("duel.beat"), String(d.score)],
    [t("hud.wpm"), String(d.wpm)],
  ]);
  show("duel");
}

/** Starts the run of a duel: the same seed, so the same text, as the one who sent it had. */
function acceptDuel() {
  const d = challenge;
  if (!d) return;
  const { board, seed, score, wpm: speed, name } = d;
  begin(d.mode, { ...d.options, seed, duel: { board, seed, score, wpm: speed, name } });
}

/** The link that challenges somebody to the run just played: the same text, and this score to beat. */
function challengeLink() {
  const { run } = game.last;
  // A duel that was lost is sent back with the score still to beat; the name follows the higher score.
  const d = game.last.duel;
  const theirs = d && d.outcome === "lost";
  const hash = duelLink({
    board: boardOf(run),
    seed: game.meta.seed,
    score: theirs ? d.score : run.score,
    wpm: theirs ? d.wpm : run.wpm,
    name: theirs ? d.name : myNick(),
  });
  return `${location.origin}${location.pathname}${hash}`;
}

async function sendChallenge() {
  const url = challengeLink();
  const text = t("duel.share", { score: game.last.run.score, mode: modeName(game.last.run) });
  track("duel-send", { mode: game.last.run.mode });
  try {
    // A phone has its own sheet for sending things; everything else gets the link on the clipboard.
    if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ text, url });
    else {
      await navigator.clipboard.writeText(`${text} ${url}`);
      toast(t("duel.copied"), 5000);
    }
  } catch (e) {
    if (e?.name !== "AbortError") toast(url, 10000);
  }
  game.last.link = url;
}

function shareText() {
  const { run } = game.last;
  return `${t("share.text", { mode: modeName(run), wpm: Math.round(run.wpm), acc: `${Math.round(run.accuracy * 100)}%`, score: run.score })} · https://keysmash.no`;
}

// ---------------------------------------------------------------- statistics

function runTable(runs) {
  if (runs.length === 0) return `<p class="muted">${esc(t("stats.empty"))}</p>`;
  const fmt = new Intl.DateTimeFormat(getLang(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `<div class="scroll"><table><thead><tr><th></th><th></th><th class="num">${esc(t("hud.score"))}</th><th class="num">${esc(t("hud.wpm"))}</th><th class="num">${esc(t("hud.acc"))}</th><th class="num">${esc(t("hud.level"))}</th><th></th></tr></thead><tbody>${runs
    .map((r) => `<tr><td>${esc(modeName(r))}</td><td>${esc(r.variant.replace(/:zen$/, ""))}</td><td class="num">${r.score}</td><td class="num">${Math.round(r.wpm)}</td><td class="num">${Math.round(r.accuracy * 100)}%</td><td class="num">${r.level || ""}</td><td>${esc(fmt.format(new Date(r.at)))}</td></tr>`)
    .join("")}</tbody></table></div>`;
}

async function showStats() {
  const layout = store.settings.layout;
  const local = store.keys(layout);
  $("stats-bests").innerHTML = runTable(Object.values(store.bests()).sort((a, b) => b.at - a.at));
  $("stats-recent").innerHTML = runTable(store.runs().slice(0, 20));
  $("stats-keys-title").textContent = t("stats.keys", { layout: LAYOUTS[layout].name });
  const paint = (keys) => {
    keyboard($("stats-keyboard"), layout, keys);
    const weak = weakKeys(keys, 8);
    $("stats-weak").textContent = weak.length ? `${t("res.weak")}: ${weak.map((k) => k.toUpperCase()).join("  ")}` : "";
  };
  paint(local);
  $("stats-cloud").hidden = true;
  show("stats");
  if (!hasPlus()) return;
  try {
    const cloud = await api.stats(layout);
    cloudKeys = cloud.keys;
    paint(cloud.keys);
    tiles($("cloud-tiles"), [
      [t("stats.runs"), String(cloud.totals.runs)],
      [t("stats.charsTotal"), String(cloud.totals.chars)],
      [t("stats.timeTotal"), clock(cloud.totals.timeMs)],
      ...Object.entries(cloud.totals.bestWpm ?? {}).map(([mode, v]) => [`${t(`mode.${mode}`)} ${t("hud.wpm")}`, String(Math.round(v))]),
    ]);
    const days = [...cloud.days].sort((a, b) => a.day.localeCompare(b.day));
    const max = Math.max(1, ...days.map((d) => d.wpm));
    $("cloud-days").innerHTML = days.map((d) => `<i style="height:${Math.round((100 * d.wpm) / max)}%" title="${esc(d.day)}: ${Math.round(d.wpm)} ${esc(t("hud.wpm"))}, ${d.runs} ${esc(t("stats.runs").toLowerCase())}"></i>`).join("");
    $("stats-cloud").hidden = false;
  } catch {
    // The local numbers are already shown.
  }
}

// ---------------------------------------------------------------- top lists

/** The nickname the account is shown under on the lists; null without an account, or before one is chosen. */
const myNick = () => me.user?.nick ?? null;

const TOP_CACHE_MS = 600000;
const TOP_RETRY_MS = 60000;
const topCache = new Map(); // list -> { at, rows, total }: a list is read once, not after every run

/** The top of a list, from memory when it was read in the last ten minutes. No score is sent to get it. */
async function topOf(board) {
  const hit = topCache.get(board);
  if (hit?.failed && Date.now() - hit.at < TOP_RETRY_MS) throw new Error("no list");
  if (hit && !hit.failed && Date.now() - hit.at < TOP_CACHE_MS) return hit;
  try {
    const got = await api.top(board);
    const list = { at: Date.now(), rows: got.rows ?? [], total: got.total ?? 0 };
    topCache.set(board, list);
    return list;
  } catch (e) {
    // A server that does not answer is not asked again after every run either: once a minute at most.
    topCache.set(board, { at: Date.now(), failed: true });
    throw e;
  }
}

/**
 * What the results screen shows of a list: a few rows with the player among them, a line about the place, and what
 * to do to keep it. `saved` is the server's answer when the run was sent; without it the player's best run in this
 * browser is drawn in where it would stand, stored nowhere.
 */
function standing(board, list, run, saved) {
  if (!list) return { board, state: "none" };
  const nick = myNick();
  const complete = list.total <= list.rows.length;
  if (nick && !saved) {
    // On the lists, but this run was not taken (or the answer never came): the list as it is.
    const rows = list.rows.slice(0, 5).map((r) => ({ ...r, me: r.nick.toLowerCase() === nick.toLowerCase() }));
    return { board, state: rows.length ? "ok" : "none", rows, rank: null, total: list.total, saved: false, note: "", cta: null };
  }
  let entry;
  let placed;
  let note;
  let total;
  if (saved) {
    const old = list.rows.find((r) => r.nick.toLowerCase() === nick.toLowerCase());
    const from = saved.best ? run : (old ?? store.bests()[board] ?? run);
    entry = { nick, plus: hasPlus(), score: saved.score, wpm: from.wpm, accuracy: from.accuracy };
    placed = place(list.rows, entry, { rank: saved.rank, complete });
    total = saved.total;
    note = `▲ ${t(saved.best ? "top.resBest" : "top.res", { rank: saved.rank, total })}`;
    // What was read is behind by this result: remember the list with it in.
    if (placed.inside) topCache.set(board, { at: list.at, rows: placed.rows.slice(0, 50).map(({ me, ...r }) => r), total });
  } else {
    const mine = store.bests()[board] ?? run;
    entry = { nick: t("top.youRow"), plus: false, score: mine.score, wpm: mine.wpm, accuracy: mine.accuracy, preview: true };
    placed = place(list.rows, entry, { complete });
    total = list.total + 1;
    note = list.total === 0 ? t("top.first") : placed.inside ? t("top.wouldBe", { rank: placed.rank, total }) : t("top.outside", { n: list.rows.length, total: list.total });
  }
  return { board, state: "ok", rows: miniList(placed, entry), rank: placed.rank, total, saved: !!saved, note, cta: saved ? null : me.user ? "nick" : "login" };
}

function sendTop(run) {
  const { mode, variant, layout, durationMs, score, wpm: speed, accuracy: acc, level, chars } = run;
  return api.saveTop({ run: { mode, variant, layout, durationMs, score, wpm: speed, accuracy: acc, level, chars } });
}

/** The lists offered: the day's challenge, and the ones for the options chosen on the menu. */
function topBoards() {
  const s = store.settings;
  const day = daily?.day ?? today();
  return [
    boardKey("daily", day),
    boardKey("daily", today(Date.parse(day) - 86400000)),
    boardKey("sprint", `${s.words}:${s.sprintSeconds}`),
    boardKey("codesprint", `${s.code}:${s.sprintSeconds}`),
    boardKey("words", s.words),
    boardKey("keys", s.layout),
    boardKey("code", s.code),
  ].filter(Boolean);
}

/** A list's key from outside (an address, a program), or undefined when it is not one. */
const asBoard = (key) => boardKey(...String(key ?? "").split(/:(.*)/s).slice(0, 2)) ?? undefined;

function boardName(board) {
  const [mode, what, seconds] = board.split(":");
  const day = daily?.day ?? today();
  const parts = [t(`mode.${mode}`)];
  if (mode === "daily") parts.push(what === day ? t("top.today") : what === today(Date.parse(day) - 86400000) ? t("top.yesterday") : what);
  else if (mode === "keys") parts.push(LAYOUTS[what]?.name ?? what);
  else if (mode === "code" || mode === "codesprint") parts.push(CODE[what]?.name ?? what);
  else parts.push(t(`lang.${what}`));
  if (seconds) parts.push(t("seconds", { n: seconds }));
  return parts.join(" · ");
}

function renderTop(fresh = false) {
  const nick = myNick();
  let n = 0;
  const row = (r, cls) =>
    `<tr${cls ? ` class="${cls}"` : ""} style="--i:${n++}"><td class="num">${r.rank}</td><td>${esc(r.nick)}${r.plus ? ' <span class="badge">Plus</span>' : ""}</td><td class="num">${r.score}</td><td class="num">${Math.round(r.wpm)}</td><td class="num">${Math.round(r.accuracy * 100)}%</td></tr>`;
  const gap = `<tr><td class="gap" colspan="5">…</td></tr>`;
  const same = (r) => !!nick && r.nick.toLowerCase() === nick.toLowerCase();
  // Somebody who is not on the lists sees where their best run in this browser would stand; it is stored nowhere.
  const preview = !nick && top.mine && top.would ? { ...top.mine, rank: top.would, nick: t("top.youRow"), plus: false } : null;
  let body = top.rows.map((r) => row(r, same(r) ? "me" : "")).join("");
  if (preview) {
    const at = top.rows.findIndex((r) => r.rank >= preview.rank);
    const html = row(preview, "me preview");
    if (at >= 0) body = top.rows.map((r, i) => (i === at ? html : "") + row(i >= at ? { ...r, rank: r.rank + 1 } : r)).join("");
    else body += (preview.rank > top.rows.length + 1 ? gap : "") + html;
  } else if (top.me && !top.rows.some(same)) body += gap + row(top.me, "me");
  $("top-list").classList.toggle("smash", fresh);
  $("top-list").innerHTML = body
    ? `<div class="scroll"><table><thead><tr><th class="num">#</th><th>${esc(t("top.player"))}</th><th class="num">${esc(t("hud.score"))}</th><th class="num">${esc(t("hud.wpm"))}</th><th class="num">${esc(t("hud.acc"))}</th></tr></thead><tbody>${body}</tbody></table></div>`
    : "";
  $("top-note").textContent = top.state === "error" ? t("top.error") : top.state !== "ok" ? "" : top.total === 0 ? t("top.empty") : t("top.total", { n: top.total });
  let standing = "";
  if (nick) standing = `${t("top.as", { nick })} ${top.state !== "ok" ? "" : top.me ? t("top.rank", { rank: top.me.rank, total: top.total, score: top.me.score }) : t("top.unranked")}`;
  else {
    const would = preview ? t("top.would", { rank: preview.rank, score: preview.score }) : top.state === "ok" && !top.mine ? t("top.play") : "";
    standing = `${would} ${t(me.user ? "top.pick" : "top.none")}`;
  }
  $("top-nick").textContent = standing.trim();
  $("top-login").hidden = !!me.user;
  $("nick-form").hidden = !me.user;
  $("nick-remove").hidden = !nick;
}

/** Opens the top lists on `board` (or the one shown last, or the day's challenge) and fetches it. */
async function showTop(board) {
  const list = topBoards();
  const wanted = board ?? (list.includes(top.board) ? top.board : list[0]);
  if (!list.includes(wanted)) list.push(wanted);
  options($("top-board"), list.map((b) => [b, boardName(b)]), wanted);
  if (game.screen !== "top") $("nick-input").value = myNick() ?? "";
  // The best run of this list that the browser remembers (the lists and the personal bests share their keys).
  const mine = store.bests()[wanted] ?? null;
  top = { board: wanted, rows: [], total: 0, me: null, would: null, mine, state: "loading" };
  renderTop();
  show("top");
  try {
    const got = await api.top(wanted, myNick() ? { nick: myNick() } : mine ? { score: mine.score } : {});
    if (top.board !== wanted) return; // another list was chosen meanwhile
    top = { board: wanted, rows: got.rows ?? [], total: got.total ?? 0, me: got.me ?? null, would: got.would ?? null, mine, state: "ok" };
    topCache.set(wanted, { at: Date.now(), rows: top.rows, total: top.total });
  } catch {
    if (top.board !== wanted) return;
    top.state = "error";
  }
  renderTop(top.state === "ok");
}

/** Chooses or changes the account's nickname (null: takes it away, and the account off the lists). */
async function saveNick(nick) {
  const had = myNick();
  try {
    const r = await api.setNick({ nick });
    me.user.nick = r.nick;
    $("nick-input").value = r.nick ?? "";
    toast(t(r.nick ? "top.saved" : "top.removed"));
    track(r.nick ? "top-join" : "top-leave");
    if (r.nick && !had) await sendBests();
  } catch (e) {
    toast(t(e.code === "nick_taken" ? "top.taken" : e.code === "bad_nick" ? "top.bad" : "plus.error"));
  }
  showTop(top.board);
}

/** A new player's personal bests go to the lists, so the first visit is not to an empty row. */
async function sendBests() {
  const mine = Object.values(store.bests()).filter(boardOf).sort((a, b) => b.at - a.at).slice(0, 12);
  for (const run of mine) await sendTop(run).catch(() => {});
}

// ---------------------------------------------------------------- account and Plus

const price = () => {
  const p = me.price ?? { amount: 4900, currency: "nok" };
  return new Intl.NumberFormat(getLang(), { style: "currency", currency: p.currency.toUpperCase(), maximumFractionDigits: p.amount % 100 ? 2 : 0 }).format(p.amount / 100);
};

function showPlus() {
  if (!hasPlus()) track("plus-view", { loggedIn: !!me.user });
  const buy = $("buy-btn");
  $("plus-state").textContent = hasPlus() ? t("plus.have") : t("plus.once");
  buy.hidden = hasPlus();
  buy.textContent = me.user ? t("btn.buy", { price: price() }) : t("plus.login");
  $("plus-help").textContent = me.user ? "" : t("plus.loginHelp");
  $("account").hidden = !me.user;
  if (me.user) {
    $("acct-state").textContent = me.user.plus && me.user.plusSince ? t("acct.since", { date: new Intl.DateTimeFormat(getLang(), { dateStyle: "long" }).format(new Date(me.user.plusSince)) }) : t("acct.free");
  }
  show("plus");
}

async function buy() {
  if (!me.user) {
    track("plus-login");
    return api.login("/?buy=1");
  }
  try {
    const { url } = await api.checkout();
    track("plus-checkout");
    location.href = url;
  } catch (e) {
    toast(t(e.code === "plus_off" ? "plus.off" : e.code === "already_plus" ? "plus.have" : "plus.error"));
  }
}

/**
 * Asks the server who is logged in, but only when there is a reason to think somebody is: this browser logged in
 * before, or it is just back from the login or from the payment. Everybody else plays without a single API call.
 */
async function loadAccount() {
  daily = { day: today(), seed: dailySeed(today()) };
  const back = params.has("login") || params.has("plus") || params.has("buy");
  if (accountsShown() && (store.flag("account") || back)) {
    me = await api.me();
    store.setFlag("account", !!me.user);
    if (hasPlus()) {
      try {
        daily = { ...daily, ...(await api.daily()) };
      } catch {
        // The day's text does not depend on the server; only the streak does.
      }
    }
  }
  renderAccountBar();
  if (game.screen === "home") renderHome();
}

/** What the address says after coming back from the login or from Stripe. */
async function afterReturn() {
  const clean = () => history.replaceState(null, "", location.pathname);
  if (params.get("login") === "ok") {
    clean();
    // Somebody who is on the lists already may have played before logging in: those results go to the lists now.
    const board = params.has("top") ? asBoard(params.get("top")) : undefined;
    if (myNick()) await sendBests();
    // Back from a login that started on the top lists: on with the nickname.
    if (params.has("top") && me.user) showTop(board);
  }
  else if (params.get("login") === "failed") {
    toast(t("login.failed"));
    clean();
  } else if (params.get("plus") === "cancel") {
    toast(t("plus.cancel"));
    clean();
  } else if (params.get("plus") === "ok") {
    clean();
    try {
      const r = await api.confirm(params.get("session") ?? "");
      if (r.plus) {
        me = await api.me();
        renderAccountBar();
        track("plus-bought");
        toast(t("plus.thanks"), 6000);
        showPlus();
      } else toast(t("plus.pending"), 6000);
    } catch {
      toast(t("plus.pending"), 6000);
    }
  } else if (params.has("buy") && me.user) {
    clean();
    hasPlus() ? showPlus() : buy();
  }
}

// ---------------------------------------------------------------- own texts (Plus)

async function showPacks() {
  show("packs");
  $("pack-form").hidden = true;
  $("packs-list").innerHTML = "";
  try {
    const { packs } = await api.packs();
    $("packs-list").innerHTML =
      packs.length === 0
        ? `<p class="muted">${esc(t("packs.empty"))}</p>`
        : packs
            .map((p) => `<div class="pack"><b>${esc(p.name)}</b><span class="muted">${esc(t(`packs.kind.${p.kind}`))}</span><span class="grow"></span><button type="button" class="primary" data-pack-play="${esc(p.id)}">${esc(t("btn.play"))}</button><button type="button" data-pack-edit="${esc(p.id)}">${esc(t("btn.edit"))}</button><button type="button" class="danger" data-pack-del="${esc(p.id)}">${esc(t("btn.remove"))}</button></div>`)
            .join("");
  } catch {
    toast(t("plus.error"));
  }
}

function editPack(pack) {
  editingPack = pack?.id ?? null;
  $("pack-name").value = pack?.name ?? "";
  $("pack-kind").value = pack?.kind ?? "text";
  $("pack-content").value = pack?.content ?? "";
  $("pack-form").hidden = false;
  $("pack-name").focus();
}

// ---------------------------------------------------------------- input

const typing = (el) => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") && el.id !== "kb";

document.addEventListener("keydown", (e) => {
  if (typing(e.target)) return;
  const shortcut = (e.ctrlKey || e.metaKey) && !e.altKey; // AltGr is reported as Ctrl+Alt: that is typing
  if (shortcut) return;
  if (game.screen === "play") {
    if (e.key === "Escape") {
      e.preventDefault();
      if (game.phase === "running") pause();
      else if (game.phase === "paused" || game.phase === "ready") quit();
      return;
    }
    if (e.key === "Tab") return;
    if (e.key.length === 1 || e.key === "Enter" || e.key === "Backspace") {
      // Space would scroll, Backspace go back, and ' and / open Firefox's quick find.
      e.preventDefault();
      if (!e.repeat || game.phase === "running") press(e.key);
    }
    return;
  }
  if (e.key === "Escape" && game.screen !== "home") {
    e.preventDefault();
    show("home");
  } else if (game.screen === "duel" && e.key === "Enter") {
    e.preventDefault();
    acceptDuel();
  } else if (game.screen === "results" && e.key === "Enter") {
    e.preventDefault();
    begin(game.mode, game.opts);
  } else if (game.screen === "home" && !e.repeat) {
    const list = visibleModes();
    const n = Number(e.key);
    if (e.key === "Enter" && document.activeElement?.tagName !== "BUTTON" && document.activeElement?.tagName !== "SUMMARY") {
      e.preventDefault();
      choose(list.some((m) => m.id === store.flag("lastMode")) ? store.flag("lastMode") : "keys");
    } else if (n >= 1 && n <= list.length) {
      e.preventDefault();
      choose(list[n - 1].id);
    }
  }
});

// Touch keyboards: the characters arrive as input events on the hidden field.
$("kb").addEventListener("input", (e) => {
  if (e.inputType === "deleteContentBackward") press("Backspace");
  else if (e.inputType === "insertLineBreak") press("Enter");
  else for (const ch of e.data ?? "") press(ch);
  $("kb").value = "";
});
$("kb").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.isComposing) press("Enter");
});

function choose(modeId) {
  audio.unlock();
  const mode = MODES.find((m) => m.id === modeId);
  if (!mode) return;
  if (mode.plus && !hasPlus()) return showPlus();
  if (modeId === "pack") return showPacks();
  begin(modeId);
}

$("modes").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]");
  if (b) choose(b.dataset.mode);
});

$("stage").addEventListener("pointerdown", (e) => {
  if (e.target.closest("button")) return;
  focusKeyboard();
  if (game.phase === "ready") go();
});

const on = (id, fn) => $(id).addEventListener("click", fn);
on("logo", () => (game.screen === "play" && game.phase === "running" ? pause() : game.screen === "play" ? quit() : show("home")));
on("resume-btn", go);
on("restart-btn", () => begin(game.mode, game.opts));
on("quit-btn", quit);
on("again-btn", () => begin(game.mode, game.opts));
on("res-home-btn", () => show("home"));
on("stats-home-btn", () => show("home"));
on("plus-home-btn", () => show("home"));
on("packs-home-btn", () => show("home"));
on("top-home-btn", () => show("home"));
on("duel-home-btn", () => show("home"));
on("duel-go-btn", acceptDuel);
on("duel-btn", sendChallenge);
on("top-btn", () => {
  if (game.phase === "running") pause();
  showTop();
});
on("res-top-btn", () => showTop(boardOf(game.last?.run) ?? undefined));
on("res-board-cta", () => {
  const board = game.last?.board?.board;
  if (me.user) return showTop(board).then(() => $("nick-input").focus());
  track("top-login");
  api.login(`/?login=ok&top=${encodeURIComponent(board ?? "")}`);
});
on("top-login", () => {
  track("top-login");
  api.login(`/?login=ok&top=${encodeURIComponent(top.board ?? "")}`);
});
on("nick-remove", () => {
  if (confirm(t("top.confirm"))) saveNick(null);
});
$("top-board").addEventListener("change", (e) => showTop(e.target.value));
$("top-form").addEventListener("submit", (e) => e.preventDefault());
$("nick-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const nick = $("nick-input").value.trim();
  if (!nickOk(nick)) return toast(t("top.bad"));
  saveNick(nick);
});
on("stats-btn", () => {
  if (game.phase === "running") pause();
  showStats();
});
on("plus-btn", showPlus);
on("account-btn", () => {
  if (me.user) return showPlus();
  track("login");
  api.login("/?login=ok");
});
on("buy-btn", buy);
on("sound-btn", () => {
  store.set("muted", !store.settings.muted);
  applySound();
  audio.unlock();
  if (game.screen === "play") focusKeyboard();
});
on("lang-btn", () => {
  store.set("ui", getLang() === "en" ? "nb" : "en");
  store.setFlag("langChosen", true);
  applyLang();
});
on("copy-btn", async () => {
  try {
    await navigator.clipboard.writeText(shareText());
    $("copy-btn").textContent = t("btn.copied");
  } catch {
    toast(shareText(), 8000);
  }
});
on("clear-btn", () => {
  if (!confirm(t("stats.confirm"))) return;
  store.clear();
  showStats();
});
on("logout-btn", async () => {
  await api.logout().catch(() => {});
  me = { available: false, user: null, plus: "off" };
  store.setFlag("account", false);
  cloudKeys = null;
  await loadAccount();
  show("home");
});
on("delete-btn", async () => {
  if (!confirm(t("acct.confirm"))) return;
  try {
    await api.deleteAccount();
    me = { available: false, user: null, plus: "off" };
    store.setFlag("account", false);
    cloudKeys = null;
    await loadAccount();
    show("home");
    toast(t("acct.deleted"));
  } catch {
    toast(t("plus.error"));
  }
});
$("results").addEventListener("click", (e) => {
  if (e.target.closest('[data-go="plus"]')) showPlus();
});
on("pack-new", () => editPack(null));
on("pack-cancel", () => ($("pack-form").hidden = true));
$("pack-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api.savePack({ name: $("pack-name").value.trim(), kind: $("pack-kind").value, content: $("pack-content").value }, editingPack);
    showPacks();
  } catch (err) {
    toast(err.code === "too_many" ? "50 max" : t("plus.error"));
  }
});
$("packs-list").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  try {
    if (b.dataset.packPlay) begin("pack", { pack: await api.pack(b.dataset.packPlay) });
    else if (b.dataset.packEdit) editPack(await api.pack(b.dataset.packEdit));
    else if (b.dataset.packDel && confirm(t("packs.confirm"))) {
      await api.deletePack(b.dataset.packDel);
      showPacks();
    }
  } catch {
    toast(t("plus.error"));
  }
});

$("options").addEventListener("submit", (e) => e.preventDefault());
$("options").addEventListener("change", (e) => {
  const map = { "opt-layout": "layout", "opt-words": "words", "opt-code": "code", "opt-theme": "theme" };
  const id = e.target.id;
  if (map[id]) store.set(map[id], e.target.value);
  else if (id === "opt-level") store.set("startLevel", Number(e.target.value));
  else if (id === "opt-seconds") store.set("sprintSeconds", Number(e.target.value));
  else if (id === "opt-zen") store.set("zen", e.target.checked);
  else if (id === "opt-keyboard") store.set("keyboard", e.target.checked);
  else if (id === "opt-hints") store.set("hints", e.target.checked);
  if (id === "opt-theme") applyTheme();
  if (id === "opt-layout") cloudKeys = null;
});
$("opt-volume").addEventListener("input", (e) => {
  store.set("volume", Number(e.target.value));
  if (store.settings.muted) store.set("muted", false);
  applySound();
  audio.unlock();
  audio.hit(0);
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && !TEST) pause();
});
window.addEventListener("blur", () => {
  if (!TEST && game.rain) pause();
});

let resizeTimer = 0;
const refit = () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (game.screen !== "play") return;
    const cols = fit();
    if (game.rain) {
      game.rain.cols = cols;
      for (const d of game.rain.drops) d.x = Math.max(0, Math.min(d.x, cols - d.text.length));
    }
  }, 100);
};
window.addEventListener("resize", refit);
// The board also changes size when the HUD wraps onto a second line or the fonts arrive.
if (globalThis.ResizeObserver) new ResizeObserver(refit).observe($("stage"));
window.visualViewport?.addEventListener("resize", () => {
  // A touch keyboard does not always shrink the page: follow the part that can be seen.
  document.body.style.height = `${window.visualViewport.height}px`;
  refit();
});

// ---------------------------------------------------------------- the loop

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(100, now - lastFrame);
  lastFrame = now;
  if (game.screen === "play") {
    if (!TEST && game.phase === "running") advance(dt);
    renderer.draw(game.rain, dt, hint());
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- for programs and language models

function snapshot() {
  const base = { address: location.hash, screen: game.screen, phase: game.phase, mode: game.mode, variant: game.meta?.variant ?? null, seed: game.meta?.seed ?? null, test: TEST, shout: lastShout, meter: game.rain || game.sprint ? streakMeter((game.rain ?? game.sprint).words) : null };
  if (game.screen === "play" && game.rain) {
    const s = game.rain;
    const low = lowest(s);
    return {
      ...base,
      kind: "rain",
      time: Math.round(s.time),
      score: s.score,
      level: s.level,
      lives: s.zen ? null : s.lives,
      streak: s.combo,
      words: s.words,
      maxWords: s.maxWords,
      wpm: Math.round(wpm(s) * 10) / 10,
      accuracy: Math.round(accuracy(s) * 1000) / 1000,
      hits: s.hits,
      misses: s.misses,
      target: s.target,
      lowest: low?.id ?? null,
      drops: [...s.drops].sort((a, b) => b.y - a.y).map((d) => ({ id: d.id, text: d.text, left: d.text.slice(d.typed), y: Math.round(d.y * 1000) / 1000, x: d.x, gold: d.gold, caseSensitive: d.cs })),
    };
  }
  if (game.screen === "play" && game.sprint) {
    const s = game.sprint;
    return {
      ...base,
      kind: "sprint",
      time: Math.round(s.time),
      left: Math.round(s.durationMs - s.time),
      wpm: Math.round(sprintWpm(s) * 10) / 10,
      accuracy: Math.round(sprintAccuracy(s) * 1000) / 1000,
      hits: s.hits,
      misses: s.misses,
      words: s.words,
      maxWords: s.maxWords,
      pos: s.pos,
      next: s.chars[s.pos] ?? null,
      upcoming: s.chars.slice(s.pos, s.pos + 80).join(""),
    };
  }
  const lists = game.screen === "top" ? { top: { ...top, nick: myNick() } } : {};
  return { ...base, result: game.last?.run ?? null, record: game.last?.record ?? null, rank: game.last?.top ?? null, board: game.last?.board ?? null, duel: game.last?.duel ?? (game.screen === "duel" ? challenge : null), link: game.last?.link ?? null, ...lists };
}

const HELP = `keysmash: play and check the game without looking at the screen.
Open the page with ?test=1 to stop the clock (time only moves with step()) and silence the sound; add &seed=123 for a repeatable run.
  keysmash.modes()                 the modes that can be started
  keysmash.start(mode, options)    options: { seed, level, zen, seconds, words: "en"|"nb", code, weak: [...], pack: {name, kind, content} }
  keysmash.type("text")            types the characters; "\\n" is Enter and "\\b" is Backspace. The first Space or Enter starts a rain run.
  keysmash.step(ms)                moves the game clock (test mode)
  keysmash.state()                 the game as an object: score, lives, drops (lowest first) or the sprint text ahead
  keysmash.text()                  the same as text: what a person would see
  keysmash.autoplay({ ms, wpm, errorRate })   a simulated player for that much game time (test mode); returns state()
  keysmash.top(board)              opens a top list ("sprint:en:60", "words:nb", "daily:2026-12-23"; none: the day's challenge); state().top has its rows
  keysmash.open("#duel?...")       goes where an address leads: "#top/words:nb", "#stats", "#play/sprint:en:60", or a duel (state().duel; start it with accept())
  keysmash.accept()                takes the duel on the screen: the same seed and text as the one who sent it
  keysmash.challenge()             after a run: the link that challenges somebody to the same run
  keysmash.pause() / resume() / home() / results()
Every call returns the new state (text() returns a string).`;

function describe() {
  if (game.screen === "play" && game.rain) return `[${game.phase}] ${game.mode} ${game.meta.variant}\n${rainText(game.rain)}`;
  if (game.screen === "play" && game.sprint) return `[${game.phase}] ${game.mode} ${game.meta.variant}\n${sprintText(game.sprint)}`;
  const visible = [...document.querySelectorAll(`#${game.screen} h2, #${game.screen} h3, #${game.screen} p, #${game.screen} .tile, #${game.screen} button, #${game.screen} tr`)]
    .filter((el) => el.offsetParent !== null && !el.closest("form"))
    .map((el) => (el.tagName === "BUTTON" ? `[${el.innerText.replace(/\s+/g, " ").trim()}]` : el.innerText.replace(/\s+/g, " ").trim()))
    .filter(Boolean);
  return `screen: ${game.screen}\n${visible.join("\n")}`;
}

window.keysmash = {
  help: () => HELP,
  modes: () => visibleModes().map((m) => m.id),
  start(mode, options = {}) {
    if (!begin(mode, options)) return { error: "cannot start", ...snapshot() };
    return snapshot();
  },
  type(text) {
    for (const ch of String(text)) press(ch === "\n" ? "Enter" : ch === "\b" ? "Backspace" : ch);
    return snapshot();
  },
  step(ms) {
    advance(Number(ms) || 0);
    return snapshot();
  },
  autoplay({ ms = 10000, wpm: speed = 40, errorRate = 0 } = {}) {
    if (game.phase === "ready") go();
    const perKey = 60000 / (speed * 5);
    const random = rng(game.meta?.seed ?? 1);
    for (let left = ms; left > 0 && game.phase === "running"; left -= perKey) {
      advance(perKey);
      if (game.phase !== "running") break;
      let next = null;
      if (game.rain) {
        const d = game.rain.target !== null ? game.rain.drops.find((x) => x.id === game.rain.target) : lowest(game.rain);
        next = d ? d.text[d.typed] : null;
      } else next = game.sprint.chars[game.sprint.pos] ?? null;
      if (next !== null) press(random() < errorRate ? "§" : next === "\n" ? "Enter" : next);
    }
    return snapshot();
  },
  pause() {
    pause();
    return snapshot();
  },
  resume() {
    go();
    return snapshot();
  },
  home() {
    game.phase = "idle";
    show("home");
    return snapshot();
  },
  top(board) {
    showTop(asBoard(board));
    return snapshot();
  },
  open(hash) {
    if (!openLink(String(hash))) show("home");
    return snapshot();
  },
  accept() {
    acceptDuel();
    return snapshot();
  },
  challenge: () => (game.last && duelOk(boardOf(game.last.run)) ? challengeLink() : null),
  results: () => game.last,
  state: snapshot,
  text: describe,
};

// ---------------------------------------------------------------- start

applyTheme();
applyLang();
show("home");
requestAnimationFrame(frame);
loadAccount()
  .then(afterReturn)
  .then(() => {
    // A link to a screen, a mode or a duel; a login that came back has already gone where it was going.
    if (landing && game.screen === "home") openLink(landing);
  });
window.addEventListener("hashchange", () => {
  if (location.hash !== addressOf() && !(game.screen === "play" && game.phase === "running")) openLink() || show("home");
});
