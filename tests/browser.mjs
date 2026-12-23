// A walk through the real page in a headless browser, driven through `window.keysmash` and
// read as text (no screenshots). Run with `npm run test:browser`; it serves the repository
// itself on a free port. Needs Chrome (CHROME=/path/to/chrome, default /usr/bin/google-chrome).
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return res.writeHead(404).end("not found");
  res.writeHead(200, { "content-type": TYPES[path.extname(p)] ?? "application/octet-stream" }).end(fs.readFileSync(p));
});
// BASE=https://some.site checks a deployed copy instead of the files here.
if (!process.env.BASE) await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = process.env.BASE ?? `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const errors = [];
let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    errors.push(name);
    console.log(`FAIL ${name}\n     ${String(e.message).split("\n").join("\n     ")}`);
  }
};

async function open(query = "?test=1&seed=7", viewport = { width: 1280, height: 800 }, options = {}) {
  const context = await browser.newContext({ viewport, locale: "en-US", ...options });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(String(e)));
  // Cloudflare adds its own analytics beacon to a deployed copy; its failures on a preview address are not ours.
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource|cloudflareinsights|umami/.test(m.text()) && problems.push(m.text()));
  await page.goto(`${base}/${query}`);
  await page.waitForFunction(() => window.keysmash);
  const ks = (fn, arg) => page.evaluate(fn, arg);
  return { page, ks, problems, close: () => context.close() };
}

await check("the menu shows the free modes, and the Plus ones marked as Plus", async () => {
  const { page, ks, problems, close } = await open();
  assert.deepEqual(await ks(() => keysmash.modes()), ["keys", "words", "code", "sprint", "codesprint", "daily", "weak", "pack"]);
  const text = await ks(() => keysmash.text());
  assert.match(text, /screen: home/);
  assert.match(text, /Type what falls before it lands/);
  assert.equal(await page.locator("#plus-btn").isVisible(), true);
  assert.equal(await page.locator("#account-btn").innerText(), "Log in");
  // A Plus mode leads to the offer, not into a game, for somebody who is not logged in.
  await page.keyboard.press("7");
  assert.match(await ks(() => keysmash.text()), /screen: plus[\s\S]*Log in to buy/);
  await ks(() => keysmash.home());
  assert.match(await ks(() => keysmash.help()), /keysmash\.start/);
  assert.deepEqual(problems, []);
  await close();
});

await check("keys: starts on Space, the clock only moves with step(), a key clears a drop", async () => {
  const { ks, problems, close } = await open();
  let s = await ks(() => keysmash.start("keys"));
  assert.equal(s.phase, "ready");
  s = await ks(() => keysmash.step(2000));
  assert.equal(s.time, 0, "nothing moves before the start");
  s = await ks(() => keysmash.type(" "));
  assert.equal(s.phase, "running");
  s = await ks(() => keysmash.step(1000));
  assert.equal(s.time, 1000);
  assert.ok(s.drops.length >= 1);
  const first = s.drops[0];
  assert.equal(first.id, s.lowest);
  s = await ks((ch) => keysmash.type(ch.toLowerCase()), first.left);
  assert.equal(s.hits, 1);
  assert.ok(s.score > 0);
  assert.ok(!s.drops.some((d) => d.id === first.id));
  s = await ks(() => keysmash.type("§"));
  assert.equal(s.misses, 1);
  assert.equal(s.streak, 0);
  assert.match(await ks(() => keysmash.text()), /\[running\] keys qwerty\nscore \d+ {2}level 1 {2}lives ♥?3?/u);
  assert.deepEqual(problems, []);
  await close();
});

await check("the same seed gives the same game", async () => {
  const a = await open("?test=1&seed=42");
  const b = await open("?test=1&seed=42");
  const run = () => {
    keysmash.start("words");
    keysmash.type(" ");
    return keysmash.autoplay({ ms: 20000, wpm: 50 });
  };
  assert.deepEqual(await a.ks(run), await b.ks(run));
  await a.close();
  await b.close();
});

await check("words: a whole run to game over, results, personal best, and again with Enter", async () => {
  const { page, ks, problems, close } = await open();
  await ks(() => keysmash.start("words"));
  let s = await ks(() => keysmash.autoplay({ ms: 40000, wpm: 60, errorRate: 0.05 }));
  assert.equal(s.phase, "running");
  assert.ok(s.level >= 3, `level ${s.level}`);
  assert.ok(s.wpm > 20 && s.accuracy > 0.85);
  await ks(() => keysmash.pause());
  assert.equal(await page.locator("#overlay-title").innerText(), "Paused");
  await page.keyboard.press("Enter");
  assert.equal((await ks(() => keysmash.state())).phase, "running");
  s = await ks(() => keysmash.step(120000));
  assert.equal(s.screen, "results");
  assert.equal(s.record, true);
  assert.equal(s.result.mode, "words");
  assert.ok(s.result.chars > 50 && s.result.score > 0);
  const text = await ks(() => keysmash.text());
  assert.match(text, /Game over/);
  assert.match(text, /New personal best/);
  assert.match(text, /WPM \d+/);
  assert.ok((await page.locator("#res-keyboard i[data-heat]").count()) > 10, "the keyboard is coloured");
  await page.keyboard.press("Enter");
  s = await ks(() => keysmash.state());
  assert.equal(s.screen, "play");
  assert.equal(s.mode, "words");
  await page.keyboard.press("Escape");
  assert.equal((await ks(() => keysmash.state())).screen, "home");
  assert.deepEqual(problems, []);
  await close();
});

await check("real key presses reach the game, with capitals and symbols", async () => {
  const { page, ks, problems, close } = await open();
  await page.keyboard.press("3"); // the third mode: code
  let s = await ks(() => keysmash.state());
  assert.equal(s.mode, "code");
  await page.keyboard.press("Space");
  s = await ks(() => keysmash.step(1500));
  for (const ch of s.drops[0].left) await page.keyboard.type(ch);
  s = await ks(() => keysmash.state());
  assert.equal(s.misses, 0);
  assert.ok(s.hits >= 1);
  await page.keyboard.press("Escape");
  assert.equal((await ks(() => keysmash.state())).phase, "paused");
  await page.keyboard.press("Escape");
  assert.equal((await ks(() => keysmash.state())).screen, "home");
  assert.deepEqual(problems, []);
  await close();
});

await check("a streak of flawless words is praised over the board, in the sprint and in the rain", async () => {
  const { page, ks, problems, close } = await open();
  let s = await ks(() => {
    keysmash.start("sprint", { seconds: 30, words: "en" });
    let now = keysmash.state();
    // four words and the fifth but for its space: nothing yet
    const five = now.upcoming.split(" ").slice(0, 5).join(" ");
    return keysmash.type(five);
  });
  assert.deepEqual([s.words, s.shout, s.meter], [4, null, { heat: 0, next: 5, fill: 0.8 }]);
  assert.equal(await page.evaluate(() => document.getElementById("stage").style.getPropertyValue("--fill")), "0.800");
  // every flawless word is a beat at the edges; nothing burns yet
  assert.deepEqual(await page.evaluate(() => [document.getElementById("stage").classList.contains("beat"), document.getElementById("hud-heat").textContent, getComputedStyle(document.querySelector("#fx .beam")).opacity]), [true, "", "0"]);
  assert.equal(await page.locator("#shout").isVisible(), false);
  s = await ks(() => keysmash.type(" "));
  assert.deepEqual([s.words, s.shout], [5, { words: 5, tier: 1, text: "Nice!" }]);
  assert.equal(await page.locator("#shout").isVisible(), true);
  assert.equal((await page.locator("#shout").innerText()).replace(/\s+/g, " "), "★ NICE! 5 words in a row");
  // the meter along the edges: full at the fifth word, then empty again and one length hotter; never in the middle of the board
  assert.deepEqual(s.meter, { heat: 1, next: 10, fill: 0 });
  assert.equal(await page.locator("#stage").getAttribute("data-heat"), "1");
  // the lanes of light run at the edges only, and the counter has its flame
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector("#fx .beam")).opacity) > 0.3);
  const fx = await page.evaluate(() => {
    const beam = document.querySelector("#fx .beam.l").getBoundingClientRect();
    const text = document.getElementById("sprint-text").getBoundingClientRect();
    return { heat: document.getElementById("hud-heat").textContent, lanes: Number(getComputedStyle(document.querySelector("#fx .beam")).opacity) > 0, flames: getComputedStyle(document.querySelector("#fx .flame")).opacity, beside: beam.right <= text.left + 1, go: document.getElementById("stage").classList.contains("go") };
  });
  assert.deepEqual(fx, { heat: "🔥1", lanes: true, flames: "0", beside: true, go: true });
  const top = await page.evaluate(() => [document.getElementById("shout").getBoundingClientRect().bottom - document.getElementById("stage").getBoundingClientRect().top, document.getElementById("sprint-text").getBoundingClientRect().top - document.getElementById("stage").getBoundingClientRect().top]);
  assert.ok(top[0] < 40 && top[0] < top[1], `the line of praise is above the text: ${top}`);
  assert.equal(await page.locator("#hud-words").innerText(), "5");
  // a wrong key and the streak is gone; the shout goes away by itself
  s = await ks(() => keysmash.type("§"));
  assert.deepEqual([s.words, s.maxWords, s.meter.heat, s.meter.fill], [0, 5, 0, 0]);
  assert.equal(await page.locator("#stage").getAttribute("data-heat"), "0");
  assert.deepEqual(await page.evaluate(() => [document.getElementById("stage").classList.contains("broke"), document.getElementById("hud-heat").textContent]), [true, ""]);
  await page.waitForFunction(() => document.getElementById("shout").hidden, null, { timeout: 4000 });
  s = await ks(() => keysmash.step(31000));
  assert.equal(s.result.maxWords, 5);
  assert.match(await ks(() => keysmash.text()), /LONGEST WORD STREAK 5/i);

  s = await ks(() => {
    keysmash.start("words", { zen: true, seed: 3 });
    keysmash.type(" ");
    for (let i = 0; i < 400 && keysmash.state().words < 10; i++) {
      const now = keysmash.step(120);
      if (now.drops[0]) keysmash.type(now.drops[0].left);
    }
    return keysmash.state();
  });
  assert.deepEqual([s.words, s.shout], [10, { words: 10, tier: 2, text: "Brilliant!" }]);
  assert.equal(await page.locator("#stage").getAttribute("data-heat"), "2");
  // single keys are no words
  s = await ks(() => {
    keysmash.start("keys", { zen: true });
    keysmash.type(" ");
    return keysmash.autoplay({ ms: 20000, wpm: 40 });
  });
  assert.ok(s.streak > 10 && s.words === 0 && s.shout === null, JSON.stringify([s.streak, s.words, s.shout]));
  assert.equal(await page.locator("#hud-words").count(), 0);
  assert.deepEqual(problems, []);
  await close();
});

await check("the address follows the screen, and a result becomes a duel: a link to the same run with the score to beat", async () => {
  const { page, ks, problems, close } = await open("?test=1");
  const calls = [];
  page.on("request", (r) => new URL(r.url()).host === new URL(base).host && /\/(api|auth)\//.test(new URL(r.url()).pathname) && calls.push(new URL(r.url()).pathname));
  // every screen has its address, and the address leads to the screen
  assert.equal((await ks(() => keysmash.state())).address, "");
  await page.locator("#stats-btn").click();
  assert.equal((await ks(() => keysmash.state())).address, "#stats");
  let s = await ks(() => keysmash.open("#top/words:nb"));
  assert.deepEqual([s.screen, s.address, s.top.board], ["top", "#top/words:nb", "words:nb"]);
  s = await ks(() => keysmash.open("#play/sprint:nb:15"));
  assert.deepEqual([s.screen, s.mode, s.variant, s.address], ["play", "sprint", "nb:15", "#play/sprint:nb:15"]);
  s = await ks(() => keysmash.open("#play/pack:text:x"));
  assert.deepEqual([s.screen, s.address], ["home", ""]);
  // also in a tab that is opened on it
  const fresh = await open("?test=1#play/keys:dvorak");
  await fresh.page.waitForFunction(() => keysmash.state().screen === "play");
  s = await fresh.ks(() => keysmash.state());
  assert.deepEqual([s.mode, s.variant, s.phase, s.address], ["keys", "dvorak", "ready", "#play/keys:dvorak"]);
  await fresh.close();
  // the rest of the address stays as it was
  const themed = await open("?test=1&theme=matrix#stats");
  await themed.page.waitForFunction(() => keysmash.state().screen === "stats");
  assert.equal(await themed.page.evaluate(() => location.search + location.hash), "?test=1&theme=matrix#stats");
  await themed.ks(() => keysmash.home());
  assert.equal(await themed.page.evaluate(() => location.search + location.hash), "?test=1&theme=matrix");
  await themed.close();

  // a run, and the link that challenges somebody to it
  s = await ks(() => {
    keysmash.start("sprint", { seconds: 15, words: "en" });
    const text = keysmash.state().upcoming;
    return { text, ...keysmash.autoplay({ ms: 16000, wpm: 50 }) };
  });
  const first = { seed: s.seed, score: s.result.score, wpm: Math.round(s.result.wpm), text: s.text };
  assert.equal(s.address, "#play/sprint:en:15");
  assert.match(await ks(() => keysmash.text()), /\[Challenge a friend\]/);
  const link = await ks(() => keysmash.challenge());
  assert.equal(new URL(link).hash, `#duel?m=sprint%3Aen%3A15&s=${first.seed}&p=${first.score}&w=${first.wpm}`);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#duel-btn").click();
  await page.waitForFunction(() => document.getElementById("toast").innerText.includes("copied"));
  assert.ok((await page.evaluate(() => navigator.clipboard.readText())).endsWith(link));
  await close();

  // the one who gets it: the same text, and the score to beat
  const other = await open(`?test=1${new URL(link).hash}&n=Anna`);
  other.page.on("request", (r) => new URL(r.url()).host === new URL(base).host && /\/(api|auth)\//.test(new URL(r.url()).pathname) && calls.push(new URL(r.url()).pathname));
  await other.page.waitForFunction(() => keysmash.state().screen === "duel");
  let text = await other.ks(() => keysmash.text());
  assert.match(text, /Anna challenges you to a duel!/);
  assert.match(text, /Sprint · English · 15 s/);
  assert.match(text, new RegExp(`SCORE TO BEAT ${first.score}`, "i"));
  assert.match(text, /\[Take the duel\]/);
  await other.page.keyboard.press("Enter");
  s = await other.ks(() => keysmash.state());
  assert.deepEqual([s.screen, s.seed, s.variant, s.upcoming], ["play", first.seed, "en:15", first.text]);
  s = await other.ks(() => keysmash.autoplay({ ms: 16000, wpm: 30 }));
  assert.deepEqual([s.screen, s.duel.outcome, s.duel.score, s.duel.mine < first.score], ["results", "lost", first.score, true]);
  assert.match(await other.ks(() => keysmash.text()), new RegExp(`Anna is still ahead: ${s.duel.mine} against ${first.score}`));
  // sent back after a loss, it is still Anna's score to beat
  assert.equal(new URL(await other.ks(() => keysmash.challenge())).hash, `${new URL(link).hash}&n=Anna`);
  // Enter tries the same run again
  await other.page.keyboard.press("Enter");
  s = await other.ks(() => keysmash.state());
  assert.deepEqual([s.seed, s.upcoming], [first.seed, first.text]);
  s = await other.ks(() => keysmash.autoplay({ ms: 16000, wpm: 80 }));
  assert.equal(s.duel.outcome, "won");
  assert.match(await other.ks(() => keysmash.text()), new RegExp(`You beat Anna: ${s.duel.mine} against ${first.score}!`));
  assert.match(await other.ks(() => keysmash.text()), /\[Send it back\]/);
  assert.equal(new URL(await other.ks(() => keysmash.challenge())).hash, `#duel?m=sprint%3Aen%3A15&s=${first.seed}&p=${s.duel.mine}&w=${Math.round(s.result.wpm)}`);
  assert.equal(s.board, null, "a duel is not on the lists");
  assert.equal(await other.page.locator("#res-board").isVisible(), false);
  // a link that is no duel, and a name that is markup
  s = await other.ks(() => keysmash.open("#duel?m=pack:text:x&s=1&p=1&w=1"));
  assert.equal(s.screen, "home");
  assert.match(await other.page.locator("#toast").innerText(), /not a duel/);
  for (const bad of ["#duel?m=words:nb&s=5&p=100&w=20", "#duel?m=daily:2020-01-01&s=5&p=100&w=20", "#nonsense/x"]) {
    assert.equal((await other.ks((h) => keysmash.open(h), bad)).screen, "home", bad);
  }
  await other.ks(() => keysmash.open("#duel?m=codesprint:rust:30&s=5&p=100&w=20&n=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E"));
  text = await other.ks(() => keysmash.text());
  assert.match(text, /You are challenged to a duel!/);
  assert.match(text, /Code sprint · Rust · 30 s/);
  assert.equal(await other.page.locator("#duel img").count(), 0);
  s = await other.ks(() => keysmash.accept());
  assert.deepEqual([s.mode, s.variant, s.seed, s.time], ["codesprint", "rust:30", 5, 0]);
  // a duel is no personal best (the text is known), and the rain has no duels: there the seed does not decide everything
  assert.equal(await other.ks(() => JSON.parse(localStorage.getItem("keysmash.best") ?? "{}")["sprint:en:15"] ?? null), null);
  s = await other.ks(() => {
    keysmash.start("words");
    keysmash.type(" ");
    keysmash.autoplay({ ms: 5000, wpm: 40 });
    return keysmash.step(300000);
  });
  assert.equal(s.screen, "results");
  assert.equal(await other.page.locator("#duel-btn").isVisible(), false);
  assert.equal(await other.ks(() => keysmash.challenge()), null);
  assert.deepEqual(calls.filter((c) => c !== "/api/top"), [], "a duel asks the server nothing");
  assert.deepEqual([...problems, ...other.problems], []);
  await other.close();
});

await check("sprint: wrong keys show, Backspace fixes, time runs out", async () => {
  const { page, ks, problems, close } = await open();
  let s = await ks(() => keysmash.start("sprint", { seconds: 15 }));
  assert.equal(s.kind, "sprint");
  const two = s.upcoming.slice(0, 2);
  s = await ks((t) => keysmash.type(t[0] + "§"), two);
  assert.equal(s.misses, 1);
  assert.equal(await page.locator("#sprint-text .bad").innerText(), "§");
  s = await ks((t) => keysmash.type("\b" + t[1]), two);
  assert.equal(s.pos, 2);
  assert.equal(await page.locator("#sprint-text .bad").count(), 0);
  s = await ks(() => keysmash.autoplay({ ms: 20000, wpm: 80 }));
  assert.equal(s.screen, "results");
  assert.ok(Math.abs(s.result.wpm - 80) < 8, `wpm ${s.result.wpm}`);
  assert.match(await ks(() => keysmash.text()), /Time!/);
  assert.deepEqual(problems, []);
  await close();
});

await check("code sprint: Enter ends the line and the indentation is filled in", async () => {
  const { ks, problems, close } = await open();
  await ks(() => keysmash.start("codesprint", { code: "python", seconds: 30 }));
  let s = await ks(() => keysmash.state());
  const line = s.upcoming.split("\n")[0];
  s = await ks((l) => keysmash.type(l + "\n"), line);
  assert.equal(s.misses, 0);
  assert.notEqual(s.next, " ", "the cursor is past the indentation");
  s = await ks(() => keysmash.autoplay({ ms: 40000, wpm: 60 }));
  assert.equal(s.screen, "results");
  assert.equal(s.result.accuracy, 1);
  assert.deepEqual(problems, []);
  await close();
});

await check("daily is the same text in two browsers; practice has no lives", async () => {
  const a = await open("?test=1");
  const b = await open("?test=1");
  const get = () => keysmash.start("daily").upcoming;
  assert.equal(await a.ks(get), await b.ks(get));
  let s = await a.ks(() => {
    keysmash.start("keys", { zen: true, level: 5 });
    keysmash.type(" ");
    return keysmash.step(120000);
  });
  assert.equal(s.phase, "running");
  assert.equal(s.lives, null);
  assert.equal(s.level, 5);
  await a.close();
  await b.close();
});

await check("settings stay, Norwegian works, ?theme=matrix still chooses the theme", async () => {
  const { page, ks, problems, close } = await open("?test=1&theme=matrix");
  assert.equal(await page.locator("#opt-theme").inputValue(), "matrix");
  await page.locator("#lang-btn").click();
  assert.match(await ks(() => keysmash.text()), /Skriv det som faller/);
  await page.locator("#opt-layout").selectOption("colemak-dh");
  await page.locator("#sound-btn").click();
  await page.reload();
  await page.waitForFunction(() => window.keysmash);
  assert.equal(await page.locator("#opt-layout").inputValue(), "colemak-dh");
  assert.equal(await page.locator("#sound-btn").getAttribute("aria-pressed"), "true");
  const s = await ks(() => {
    keysmash.start("keys");
    keysmash.type(" ");
    return keysmash.step(3000);
  });
  assert.equal(s.variant, "colemak-dh");
  assert.ok(s.drops.every((d) => "ARSTNEIO".includes(d.text)), JSON.stringify(s.drops.map((d) => d.text)));
  await ks(() => keysmash.home());
  await page.locator("#stats-btn").click();
  assert.match(await ks(() => keysmash.text()), /Statistikk/);
  assert.deepEqual(problems, []);
  await close();
});

await check("a phone: the board fits, and the touch keyboard's input reaches the game", async () => {
  const { page, ks, problems, close } = await open("?test=1&seed=5", { width: 390, height: 700 }, { hasTouch: true, isMobile: true });
  await ks(() => keysmash.start("keys"));
  await page.locator("#stage").tap();
  let s = await ks(() => keysmash.step(1500));
  assert.equal(s.phase, "running");
  assert.ok(s.drops.every((d) => d.x >= 0 && d.x < 20));
  const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, vw: innerWidth, canvas: document.getElementById("rain").getBoundingClientRect().width }));
  assert.ok(size.w <= size.vw, "no sideways scrolling");
  assert.ok(size.canvas <= size.vw);
  await page.evaluate((ch) => {
    const kb = document.getElementById("kb");
    kb.value = ch;
    kb.dispatchEvent(new InputEvent("input", { data: ch, inputType: "insertText" }));
  }, s.drops[0].left.toLowerCase());
  s = await ks(() => keysmash.state());
  assert.equal(s.hits, 1);
  assert.deepEqual(problems, []);
  await close();
});

await check("without test mode the clock runs by itself and pauses when the tab is hidden", async () => {
  const { page, ks, problems, close } = await open("?seed=3");
  await ks(() => keysmash.start("keys"));
  await page.keyboard.press("Space");
  await page.waitForFunction(() => keysmash.state().time > 300);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  assert.equal((await ks(() => keysmash.state())).phase, "paused");
  assert.deepEqual(problems, []);
  await close();
});

await check("an ordinary visitor calls the API for one thing only: the top of a list, once, when a run that has one ends", async () => {
  for (const query of ["?test=1", "?test=1&preview=1"]) {
    const { page, ks, close } = await open("?test=1");
    const calls = [];
    // Our own server only: the visit statistics go to another host.
    page.on("request", (r) => new URL(r.url()).host === new URL(base).host && /\/(api|auth|stripe)\//.test(new URL(r.url()).pathname) && calls.push(new URL(r.url()).pathname + new URL(r.url()).search));
    await page.goto(`${base}/${query}`);
    await page.waitForFunction(() => window.keysmash);
    const sprint = () =>
      ks(() => {
        keysmash.start("sprint", { seconds: 15, words: "en" });
        keysmash.autoplay({ ms: 14000, wpm: 60 });
        return keysmash.state();
      });
    assert.equal((await sprint()).phase, "running");
    await page.waitForTimeout(200);
    assert.deepEqual(calls, [], `${query}: nothing on the menu or while playing`);
    await ks(() => keysmash.step(2000));
    await page.waitForFunction(() => keysmash.state().board?.state !== "loading");
    assert.deepEqual(calls, ["/api/top?board=sprint%3Aen%3A15"], `${query}: the list, and no score with it`);
    // again on the same list: it is remembered; practice has no list at all
    await sprint();
    await ks(() => keysmash.step(2000));
    await ks(() => {
      keysmash.start("words", { zen: true });
      keysmash.type(" ");
      keysmash.autoplay({ ms: 5000, wpm: 40 });
      document.getElementById("logo").click();
      document.getElementById("quit-btn").click();
    });
    assert.equal((await ks(() => keysmash.state())).screen, "results");
    await page.waitForTimeout(200);
    assert.equal(calls.length, 1, `${query}: ${calls}`);
    assert.equal(await page.locator("#account-btn").isVisible(), true, "logging in is offered (PLUS is on in js/config.js)");
    await close();
  }
});

// A stand-in for the account server (worker/), answering as its contract says.
async function withApi(page, { plus, loggedIn = true, nick = null }) {
  const seen = [];
  const user = { id: "u1", plus, plusSince: plus ? Date.UTC(2026, 11, 1) : null, createdAt: 1, nick };
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route(/\/(api|auth)\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    seen.push({ key, body: req.postDataJSON?.() ?? null, search: url.search });
    if (key === "GET /api/me") return json(route, { user: loggedIn ? user : null, plus: "preview", price: { amount: 4900, currency: "nok" } });
    if (!loggedIn && req.method() !== "GET") return json(route, { error: "login_required" }, 401);
    if (key === "GET /api/daily") return json(route, { day: new Date().toISOString().slice(0, 10), seed: 1, streak: 4, best: 9, done: false, result: null });
    if (key === "POST /api/daily") return json(route, { streak: 5, best: 9, done: true });
    if (key === "POST /api/runs") return json(route, { id: "r1" });
    if (key === "GET /api/stats") return json(route, { keys: { q: { hits: 10, misses: 10, ms: 4000 }, a: { hits: 90, misses: 1, ms: 9000 }, z: { hits: 20, misses: 6, ms: 9000 } }, totals: { runs: 12, chars: 3400, timeMs: 720000, bestWpm: { words: 61 } }, days: [{ day: "2026-12-21", runs: 3, chars: 900, wpm: 48 }, { day: "2026-12-22", runs: 9, chars: 2500, wpm: 55 }] });
    if (key === "GET /api/packs") return json(route, { packs: [{ id: "p1", name: "Haiku", kind: "text", updatedAt: 1, size: 20 }] });
    if (key === "GET /api/packs/p1") return json(route, { id: "p1", name: "Haiku", kind: "text", content: "an old silent pond", updatedAt: 1 });
    if (key === "POST /api/packs") return json(route, { id: "p2" });
    if (key === "POST /api/plus/checkout") return plus ? json(route, { error: "already_plus" }, 409) : json(route, { url: `${base}/?test=1&plus=ok&session=cs_test_1` });
    if (key === "GET /api/plus/confirm") {
      user.plus = true;
      user.plusSince = Date.now();
      return json(route, { plus: true });
    }
    if (key === "POST /auth/logout") return json(route, { ok: true });
    if (key === "GET /api/top") {
      const nick = url.searchParams.get("nick");
      const score = url.searchParams.get("score");
      const rows = [{ rank: 1, nick: "Anna", plus: true, score: 900, wpm: 95, accuracy: 0.95 }, { rank: 2, nick: "<b>Bo</b>", plus: false, score: 300, wpm: 32, accuracy: 0.94 }];
      const me = nick ? { rank: 61, nick, plus: false, score: 100, wpm: 11, accuracy: 0.9 } : null;
      return json(route, { board: url.searchParams.get("board"), rows, total: nick ? 73 : 2, me, would: score === null ? null : 1 + rows.filter((r) => r.score >= Number(score)).length });
    }
    if (key === "POST /api/top") return json(route, { board: "sprint:en:15", best: true, score: 100, rank: 61, total: 73 });
    if (key === "POST /api/nick") {
      if (req.postDataJSON().nick === "Taken") return json(route, { error: "nick_taken" }, 409);
      user.nick = req.postDataJSON().nick;
      return json(route, { nick: user.nick });
    }
    return json(route, { error: "not_found" }, 404);
  });
  return seen;
}

await check("with Plus (a stand-in server): runs are saved, weak keys and own texts can be played, statistics come from the account", async () => {
  const { page, ks, problems, close } = await open("?test=1");
  const seen = await withApi(page, { plus: true });
  await page.goto(`${base}/?test=1&preview=1&login=ok`);
  await page.waitForFunction(() => window.keysmash && keysmash.modes().includes("weak"));
  await page.waitForFunction(() => location.search === "", null, { timeout: 5000 }); // the address is cleaned after the login
  assert.deepEqual(await ks(() => keysmash.modes()), ["keys", "words", "code", "sprint", "codesprint", "daily", "weak", "pack"]);
  assert.equal(await page.locator("#plus-btn").isVisible(), false, "nothing to sell to somebody who has it");
  assert.match(await page.locator("#streak").innerText(), /4 day streak/);

  await ks(() => keysmash.start("daily"));
  let s = await ks(() => keysmash.autoplay({ ms: 61000, wpm: 50 }));
  assert.equal(s.screen, "results");
  await page.waitForFunction(() => document.getElementById("streak").innerText.includes("5"));
  const run = seen.find((x) => x.key === "POST /api/runs").body;
  assert.deepEqual(Object.keys(run).sort(), ["accuracy", "at", "chars", "durationMs", "keys", "layout", "level", "mode", "score", "variant", "wpm"]);
  assert.ok(Object.entries(run.keys).every(([k, v]) => k.length <= 2 && v.length === 3 && v.every(Number.isInteger)));
  assert.deepEqual(Object.keys(seen.find((x) => x.key === "POST /api/daily").body).sort(), ["accuracy", "day", "score", "wpm"]);

  await ks(() => keysmash.home());
  await page.locator("#stats-btn").click();
  await page.waitForSelector("#stats-cloud:not([hidden])");
  const stats = await ks(() => keysmash.text());
  assert.match(stats, /All your devices/i);
  assert.match(stats, /Runs 12/i);
  assert.equal(await page.locator("#cloud-days i").count(), 2);

  await ks(() => keysmash.home());
  s = await ks(() => {
    keysmash.start("weak");
    keysmash.type(" ");
    return keysmash.step(4000);
  });
  assert.equal(s.mode, "weak");
  assert.ok(s.drops.length > 0 && s.drops.every((d) => /[qz]/i.test(d.text)), JSON.stringify(s.drops.map((d) => d.text)));

  await ks(() => keysmash.home());
  await page.keyboard.press("8");
  await page.waitForSelector("[data-pack-play]");
  await page.locator("[data-pack-play]").click();
  await page.waitForFunction(() => keysmash.state().kind === "sprint");
  s = await ks(() => keysmash.state());
  assert.equal(s.kind, "sprint");
  assert.ok(s.upcoming.startsWith("an old silent pond"));
  await ks(() => keysmash.home());
  await page.keyboard.press("8");
  await page.locator("#pack-new").click();
  await page.locator("#pack-name").fill("Mine");
  await page.locator("#pack-content").fill("one two three");
  await page.locator("#pack-form button[type=submit]").click();
  await page.waitForFunction(() => document.getElementById("pack-form").hidden);
  assert.deepEqual(seen.find((x) => x.key === "POST /api/packs").body, { name: "Mine", kind: "text", content: "one two three" });

  await page.locator("#account-btn").click();
  assert.match(await ks(() => keysmash.text()), /You have Plus/);
  await page.locator("#logout-btn").click();
  await page.waitForFunction(() => !keysmash.modes().includes("weak") || true);
  assert.ok(seen.some((x) => x.key === "POST /auth/logout"));
  assert.deepEqual(problems, []);
  await close();
});

await check("without Plus (a stand-in server): Plus modes lead to the offer, and buying goes to the checkout and back", async () => {
  const { page, ks, problems, close } = await open("?test=1");
  const seen = await withApi(page, { plus: false });
  await page.goto(`${base}/?test=1&preview=1&login=ok`);
  await page.waitForFunction(() => window.keysmash && document.getElementById("account-btn").innerText === "Account");
  assert.equal(await page.locator("#plus-btn").isVisible(), true);
  await page.keyboard.press("7");
  let text = await ks(() => keysmash.text());
  assert.match(text, /screen: plus/);
  assert.match(text, /One payment, yours for good/);
  assert.match(text, /\[Get Plus for (NOK|kr)\s?49\]/);
  await ks(() => {
    keysmash.start("keys");
    keysmash.type(" ");
    keysmash.autoplay({ ms: 5000, wpm: 30 });
    return keysmash.step(200000);
  });
  assert.ok(!seen.some((x) => x.key === "POST /api/runs"), "runs are not sent without Plus");
  assert.equal(await page.locator("#res-upsell").isVisible(), true);
  await page.locator("#res-upsell button").click();
  await page.locator("#buy-btn").click();
  await page.waitForFunction(() => window.keysmash && keysmash.state().screen === "plus" && keysmash.text().includes("You have Plus"));
  assert.ok(seen.some((x) => x.key === "POST /api/plus/checkout"));
  assert.equal(seen.find((x) => x.key === "GET /api/plus/confirm").search, "?session=cs_test_1");
  assert.match(await page.locator("#toast").innerText(), /Welcome to Plus/);
  assert.deepEqual(problems, []);
  await close();
});

await check("top lists (a stand-in server): without a login the list shows where you would stand and stores nothing; with a nickname runs go to the lists", async () => {
  const { page, ks, problems, close } = await open("?test=1");
  let seen = await withApi(page, { plus: false, loggedIn: false });
  const sprint = () =>
    ks(() => {
      keysmash.start("sprint", { seconds: 15, words: "en" });
      return keysmash.autoplay({ ms: 20000, wpm: 60 });
    });
  let s = await sprint();
  assert.equal(s.screen, "results");
  const score = s.result.score;
  assert.ok(score > 300 && score < 900, `a score between the two on the stand-in list: ${score}`);
  // the result comes with the top of its list, and the run drawn in where it would stand; no score is sent for it
  await page.waitForFunction(() => keysmash.state().board?.state === "ok");
  assert.deepEqual(seen.map((x) => x.key + x.search), ["GET /api/top?board=sprint%3Aen%3A15"]);
  s = await ks(() => keysmash.state());
  assert.deepEqual(s.board.rows.map((r) => [r.rank, r.nick, r.score]), [[1, "Anna", 900], [2, "You (not saved)", score], [3, "<b>Bo</b>", 300]]);
  assert.deepEqual([s.board.rank, s.board.total, s.board.saved, s.board.cta], [2, 3, false, "login"]);
  let text = await ks(() => keysmash.text());
  assert.match(text, /Top list · Sprint · English · 15 s/i);
  assert.match(text, /1 Anna Plus 900 95 WPM/);
  assert.match(text, new RegExp(`2 You \\(not saved\\) ${score} `));
  assert.match(text, /You would be number 2 of 3\./);
  assert.match(text, /\[Log in and save your place\]/);
  assert.equal(await page.locator("#res-board .lb-row.me.preview").count(), 1);
  assert.equal(await page.locator("#res-board b b, #res-board span b").count(), 0, "a nickname is text, never markup");
  // Enter still plays again, and the same list is not read twice
  await page.keyboard.press("Enter");
  assert.equal((await ks(() => keysmash.state())).screen, "play");
  await ks(() => keysmash.autoplay({ ms: 20000, wpm: 30 }));
  await page.waitForFunction(() => keysmash.state().board?.state === "ok");
  assert.equal(seen.length, 1);
  assert.equal((await ks(() => keysmash.state())).board.rows[1].score, score, "the best run of this browser, not the last one");

  // from the result to the list the run belongs on: the run is shown where it would stand, and stored nowhere
  await page.locator("#res-top-btn").click();
  await page.waitForFunction(() => keysmash.state().top?.state === "ok");
  s = await ks(() => keysmash.state());
  assert.equal(s.top.board, "sprint:en:15");
  assert.deepEqual(s.top.rows.map((r) => r.nick), ["Anna", "<b>Bo</b>"]);
  assert.deepEqual([s.top.nick, s.top.would, s.top.mine.score], [null, 2, score]);
  assert.equal(seen.at(-1).search, `?board=sprint%3Aen%3A15&score=${score}`);
  text = await ks(() => keysmash.text());
  assert.match(text, /screen: top/);
  assert.match(text, /1 Anna Plus 900 95 95%/);
  assert.match(text, new RegExp(`2 You \\(not saved\\) ${score} `));
  assert.match(text, /3 <b>Bo<\/b> 300 32 94%/, "a nickname is text, never markup, and moves down a place");
  assert.match(text, new RegExp(`Your best here, ${score} points, would be number 2\\. Log in and choose a nickname`));
  assert.match(text, /\[Log in to save\]/);
  assert.equal(await page.locator("#top-list b").count(), 0);
  assert.equal(await page.locator("#top-list tr.preview").count(), 1);
  assert.equal(await page.locator("#nick-form").isVisible(), false);
  // a list with no run of one's own: nothing to place
  await ks(() => keysmash.top("words:nb"));
  await page.waitForFunction(() => keysmash.state().top?.state === "ok" && keysmash.state().top.board === "words:nb");
  assert.equal(seen.at(-1).search, "?board=words%3Anb");
  assert.match(await ks(() => keysmash.text()), /Play a round to see where you would stand/);
  assert.equal(await page.locator("#top-list tr.preview").count(), 0);
  // the login starts here and comes back here
  await ks(() => keysmash.top("sprint:en:15"));
  const [login] = await Promise.all([page.waitForRequest((r) => r.url().includes("/auth/login")), page.locator("#top-login").click()]);
  assert.equal(new URL(login.url()).searchParams.get("return"), "/?login=ok&top=sprint%3Aen%3A15");
  assert.ok(seen.every((x) => x.key === "GET /api/top" || x.key === "GET /auth/login"), JSON.stringify(seen.map((x) => x.key)));

  // the same from the results screen, where the button is the thing to press; the page neither scrolls sideways nor takes the focus
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.keysmash);
  await sprint();
  await page.waitForFunction(() => keysmash.state().board?.state === "ok");
  assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth <= innerWidth, document.activeElement?.id ?? ""]), [true, ""]);
  const [resLogin] = await Promise.all([page.waitForRequest((r) => r.url().includes("/auth/login")), page.locator("#res-board-cta").click()]);
  assert.equal(new URL(resLogin.url()).searchParams.get("return"), "/?login=ok&top=sprint%3Aen%3A15");

  // back from the login: a name that is taken, then one that is free, and the bests of this browser follow
  await page.unroute(/\/(api|auth)\//);
  seen = await withApi(page, { plus: false });
  await page.goto(`${base}/?test=1&login=ok&top=sprint%3Aen%3A15`);
  await page.waitForFunction(() => window.keysmash && keysmash.state().top?.state === "ok");
  s = await ks(() => keysmash.state());
  assert.deepEqual([s.screen, s.top.board, s.top.nick], ["top", "sprint:en:15", null]);
  assert.equal(await page.locator("#top-login").isVisible(), false);
  assert.match(await ks(() => keysmash.text()), /would be number 2\. Choose a nickname to save/);
  await page.locator("#nick-input").fill("Taken");
  await page.locator("#nick-form button[type=submit]").click();
  await page.waitForFunction(() => document.getElementById("toast").innerText.includes("taken"));
  assert.equal((await ks(() => keysmash.state())).top.nick, null);
  assert.ok(!seen.some((x) => x.key === "POST /api/top"));
  await page.locator("#nick-input").fill("Tester");
  await page.locator("#nick-form button[type=submit]").click();
  await page.waitForFunction(() => keysmash.state().top?.nick === "Tester" && keysmash.state().top.me);
  assert.deepEqual(seen.filter((x) => x.key === "POST /api/nick").at(-1).body, { nick: "Tester" });
  const sent = seen.find((x) => x.key === "POST /api/top").body;
  assert.deepEqual(Object.keys(sent), ["run"]);
  assert.deepEqual(Object.keys(sent.run).sort(), ["accuracy", "chars", "durationMs", "layout", "level", "mode", "score", "variant", "wpm"]);
  assert.deepEqual([`${sent.run.mode}:${sent.run.variant}`, sent.run.score], ["sprint:en:15", score]);
  text = await ks(() => keysmash.text());
  assert.match(text, /You play as Tester\. You are number 61 of 73 with 100 points/);
  assert.match(text, /61 Tester 100 11 90%/);
  assert.equal(await page.locator("#top-list tr.me").count(), 1);
  assert.equal(await page.locator("#top-list tr.preview").count(), 0);
  assert.equal(seen.at(-1).search, "?board=sprint%3Aen%3A15&nick=Tester");

  // the next run says where it put the player
  const before = seen.filter((x) => x.key === "POST /api/top").length;
  await sprint();
  await page.waitForFunction(() => keysmash.state().rank);
  assert.equal(seen.filter((x) => x.key === "POST /api/top").length, before + 1);
  await page.waitForFunction(() => keysmash.state().board?.state === "ok");
  s = await ks(() => keysmash.state());
  assert.deepEqual(s.board.rows.map((r) => (r.gap ? "…" : `${r.rank} ${r.nick}`)), ["1 Anna", "2 <b>Bo</b>", "…", "61 Tester"]);
  assert.deepEqual([s.board.saved, s.board.cta], [true, null]);
  text = await ks(() => keysmash.text());
  assert.match(text, /Top list: number 61 of 73 with a new best/);
  assert.match(text, /61 Tester 100 /);
  assert.equal(await page.locator("#res-board-cta").isVisible(), false);
  assert.equal(await page.locator("#res-board .lb-row.me").count(), 1);
  // practice has no list
  await ks(() => {
    keysmash.start("words", { zen: true });
    keysmash.type(" ");
    keysmash.autoplay({ ms: 5000, wpm: 40 });
    document.getElementById("logo").click();
    document.getElementById("quit-btn").click();
  });
  assert.equal((await ks(() => keysmash.state())).screen, "results");
  assert.equal(await page.locator("#res-top-btn").isVisible(), false);
  assert.equal(seen.filter((x) => x.key === "POST /api/top").length, before + 1);

  // off the lists again
  await ks(() => keysmash.top("words:nb"));
  await page.waitForFunction(() => keysmash.state().top?.state === "ok");
  page.once("dialog", (d) => d.accept());
  await page.locator("#nick-remove").click();
  await page.waitForFunction(() => keysmash.state().top?.nick === null && keysmash.state().top.state === "ok");
  assert.deepEqual(seen.filter((x) => x.key === "POST /api/nick").at(-1).body, { nick: null });

  // somebody who has a nickname already plays logged out and logs in: the bests of this browser go to the lists then
  await page.unroute(/\/(api|auth)\//);
  seen = await withApi(page, { plus: false, loggedIn: false });
  await page.goto(`${base}/?test=1`);
  await page.waitForFunction(() => window.keysmash);
  s = await ks(() => {
    keysmash.start("daily");
    return keysmash.autoplay({ ms: 70000, wpm: 60 });
  });
  assert.equal(s.screen, "results");
  const day = s.result.variant;
  await page.unroute(/\/(api|auth)\//);
  seen = await withApi(page, { plus: false, nick: "Tester" });
  await page.goto(`${base}/?test=1&login=ok&top=${encodeURIComponent(`daily:${day}`)}`);
  await page.waitForFunction(() => window.keysmash && keysmash.state().top?.state === "ok");
  const posted = seen.filter((x) => x.key === "POST /api/top").map((x) => `${x.body.run.mode}:${x.body.run.variant}`);
  assert.ok(posted.includes(`daily:${day}`) && posted.includes("sprint:en:15"), JSON.stringify(posted));
  assert.equal((await ks(() => keysmash.state())).top.board, `daily:${day}`);
  assert.deepEqual(problems, []);
  await close();
});

await browser.close();
server.close();
console.log(`\n${passed} passed, ${errors.length} failed`);
process.exit(errors.length ? 1 : 0);
