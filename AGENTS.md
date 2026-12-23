# Working on Keysmash (for coding agents and language models)

The site is plain files served from the repository root (`index.html`, `css/`, `js/`): no build step. `worker/` is the
account server (Rust, Cloudflare Workers + D1) and is separate; the game never needs it.

## Check your work without looking at pixels

Everything the game does can be driven and read as text.

1. **The rules, in Node** (fast, no browser): `npm test`. The rules live in `js/engine.js` (rain) and `js/sprint.js`
   (typing test) and are pure: time is passed in as milliseconds and randomness as a seeded generator.
2. **A game in the terminal**: `node tools/play.mjs --mode words --wpm 50 --seed 1` plays with a simulated player and
   prints the board as text and the result as JSON. `--interactive` takes commands on stdin
   (`type <text>`, `step <ms>`, `text`, `state`, `quit`), so you can play move by move.
3. **The real page**: `npm install && npm run test:browser` runs `tests/browser.mjs` in headless Chrome. It talks to the
   page through `window.keysmash` and reads the answers; it takes no screenshots.

### `window.keysmash` (in any browser, also in production)

Open the page with `?test=1`: the clock stands still until you move it, and the sound is off. Add `&seed=123` for a
repeatable run. Then, from the console or `page.evaluate`:

| Call | What it does |
| --- | --- |
| `keysmash.help()` | This list, as a string |
| `keysmash.modes()` | The modes that can be started: `keys`, `words`, `code`, `sprint`, `codesprint`, `daily` (and `weak`, `pack` with Plus) |
| `keysmash.start(mode, options)` | Starts a run. Options: `seed`, `level`, `zen`, `seconds`, `words` (`en`/`nb`), `code`, `weak` (keys), `pack` (`{name, kind, content}`) |
| `keysmash.type("text")` | Types the characters. `"\n"` is Enter, `"\b"` is Backspace. A rain run waits for a first Space or Enter |
| `keysmash.step(ms)` | Moves the game clock |
| `keysmash.state()` | The game as an object: screen, phase, score, lives, the drops (lowest first, with what is `left` to type), or the sprint text ahead. `words` is the streak of words typed without a wrong key, and `shout` the latest one that was shouted about (`{ words, tier, text }`: "Nice!" at 5, "Brilliant!" at 10, and on at 20, 30, 50, 75, 100); `meter` is the bar along the edges of the board, `{ heat, next, fill }` |
| `keysmash.text()` | The same as text: the board drawn with characters, or the visible text of a menu or result screen |
| `keysmash.autoplay({ ms, wpm, errorRate })` | A simulated player for that much game time |
| `keysmash.top(board)` | Opens a top list (`"sprint:en:60"`, `"words:nb"`, `"daily:2026-12-23"`; none: the day's challenge). `state().top` has `{ board, rows, total, me, nick, would, mine, state }` once `state` is `"ok"` (`mine` is the browser's own best there, `would` the place it would get when it is not stored). After a run that has a list, `state().board` is the top of it as the results screen shows it: `{ board, state, rows, rank, total, saved, note, cta }` |
| `keysmash.open("#...")` | Goes where an address leads: `#top/words:nb`, `#stats`, `#plus`, `#play/sprint:en:60` (a mode with its options), `#duel?m=…&s=…&p=…&w=…` (a duel). `state().address` is the address of what is on the screen |
| `keysmash.challenge()`, `accept()` | After a sprint, a code sprint or the daily: the link that challenges somebody to the same text (same seed, the score to beat); null after anything else. On the duel screen: takes it. `state().duel` has the score to beat and, after the run, `mine` and `outcome` (`won`, `lost`, `draw`) |
| `keysmash.pause()`, `resume()`, `home()`, `results()` | As named |

Every call returns the new state. A typical check:

```js
keysmash.start("words", { seed: 1 });
keysmash.type(" ");                      // start
let s = keysmash.step(1500);             // a drop has appeared
keysmash.type(s.drops[0].left);          // type it
keysmash.autoplay({ ms: 60000, wpm: 50, errorRate: 0.03 });
keysmash.step(300000);                   // run out the lives
keysmash.state().result;                 // the finished run
console.log(keysmash.text());            // what the result screen says
```

When you add a feature, add what it needs to `state()` and `text()` and a check in `tests/browser.mjs`, so the next
change can be verified the same way.

## Rules of the repository

- No build step and no runtime dependencies for the site. `package.json` exists for the tests only.
- Keep the rules pure (`engine.js`, `sprint.js`, `content.js`, `stats.js`): no DOM, no `Date.now()`, no `Math.random()`.
- Every interface string is in `js/i18n.js`, in English and Norwegian; a test checks that both have every key.
- Old links keep working: `?theme=matrix`.
- The look is keycaps coloured by finger (`fingerOf` in `js/layouts.js`, the themes in `js/render.js`, the same colours as CSS variables). The fonts in `fonts/` are Space Grotesk and JetBrains Mono (both SIL Open Font License).
- Anything Plus gates must be enforced by the server; the client is open source.
- Secrets never go in the repository.
