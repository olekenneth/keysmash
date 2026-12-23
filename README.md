# Keysmash

Keysmash is a fast-paced typing game: keys, words and code fall down the screen, and you type them before they land. It gets faster until you cannot keep up.

The reason I created the game was to practice and learn how to type faster and with higher precision on the keyboard.

Play it at [keysmash.no](https://keysmash.no). It is free, needs no account and works on a phone.

![Words falling as keycaps, with the keyboard under the board lighting up the next key](docs/words.png)

| The menu | Code sprint |
| --- | --- |
| ![The menu with the modes](docs/menu.png) | ![Typing a Rust snippet against the clock](docs/code-sprint.png) |

The first version was written by hand and [shown on Hacker News](https://news.ycombinator.com/item?id=38879051) in January 2024. This version is rebuilt from the feedback in that thread: softer sound with a mute button, a clear sign of what to type first, words and code instead of only single letters, a punishment for mashing the keyboard, and a difficulty that keeps rising until the run ends.

## How to play

1. Go to https://keysmash.no and pick a mode (click it, or press its number).
2. Press Space (or tap) to start. On a phone, the tap brings up the keyboard.
3. Type a falling character to clear it. With words, the first letter locks on to the word: finish it. Backspace lets go of it.
4. The framed drop is the one closest to the ground. Any order works, but lowest first is safest.
5. A wrong key breaks your streak, costs points and pushes everything down, so mashing the keyboard does not pay.
6. You have three lives, and it keeps getting faster: every run ends, with a result screen that shows your speed, your precision and the keys worth practising.

## Modes

- **Keys**: single keys in the order a typing course teaches them (resting keys, home row, top row, bottom row, digits, punctuation, symbols and capitals), for QWERTY, Norwegian QWERTY, QWERTZ, AZERTY, Dvorak, Colemak, Colemak-DH and Workman.
- **Words**: whole words, English or Norwegian, that get longer and faster.
- **Code**: operators, brackets and real tokens from JavaScript, Python, Rust or Go.
- **Sprint** and **Code sprint**: a typing test against the clock. Wrong characters show as you typed them and Backspace works; in code, Enter ends a line and the indentation is filled in for you.
- **Daily**: the same 60 seconds for everyone, new every day.
- **Practice**: any falling mode without lives and without speeding up.

Every screen has its own address (`#top/sprint:en:60`, `#stats`, `#play/words:nb`), and a result in a typing test can be sent as a **duel**: a link to exactly the same text, with your score to beat. The link holds everything; no server is asked. (The falling modes have no duels: what falls next there also depends on the width of the board and the pace of the player.)

Type five words in a row without a single wrong key and a meter of light along the edges of the board has filled: the edges flare, sparks fly up them and a line of praise shows at the top, out of the way of what you are reading. The meter fills again towards 10, 20, 30, 50, 75 and 100.

Everything that falls is a keycap in the colour of the finger that types it, and a keyboard under the board lights up the next key (both can be turned off). Also: a mute button and a volume control, four themes (`?theme=matrix` still works), English and Norwegian, statistics and personal bests kept in your browser, and top lists: every result is shown against the top of its list, and an account with a nickname puts you on it.

Fonts: [Space Grotesk](https://github.com/floriankarsten/space-grotesk) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), both under the SIL Open Font License.

## Keysmash Plus

The game is free and stays free. Plus is a one-time purchase (49 NOK, no subscription) for the things that need a server:

- history and statistics across all your devices
- **Weak keys**: practice built from the keys you miss and the ones that slow you down
- **My texts**: your own words, prose or code as game content
- a streak for the daily challenge

Login is with [Trygwe](https://login.trygwe.no) (a passkey; no password and no e-mail address) and payment is through Stripe. Visits are counted with a self-hosted Umami, without cookies. What is stored, and the terms of the purchase: [keysmash.no/terms](https://keysmash.no/terms). The server is in [`worker/`](worker/) and has its own [README](worker/README.md).

## Development

The site is plain files: no build step and no dependencies. Serve the repository root with any file server:

```
npm run serve          # python3 -m http.server 8080
npm test               # the rules, in Node (tests/*.test.js)
npm install && npm run test:browser   # the real page in headless Chrome, read as text
```

- `js/engine.js` (falling drops) and `js/sprint.js` (typing test) are the rules: pure functions, no DOM, no clock, seeded randomness.
- `js/content.js`, `js/layouts.js` and `js/data/` decide what falls; `js/render.js` draws it; `js/audio.js` makes the sounds; `js/app.js` is the page.
- `worker/` is the account server (Rust on Cloudflare Workers with D1): login, Plus and what Plus stores. The game works without it.

### Playing without a screen

The game can be played and checked as text, by a script or a language model, with no clicking and no screenshots:

```
node tools/play.mjs --mode words --wpm 50 --seed 1      # a simulated player, frames as text, the result as JSON
node tools/play.mjs --mode keys --interactive           # commands on stdin: type <text> | step <ms> | text | state | quit
```

In the browser the same is available as `window.keysmash` (`keysmash.help()` lists it). Open the page with `?test=1` and the clock only moves when `keysmash.step(ms)` is called; `&seed=123` makes a run repeatable. See [AGENTS.md](AGENTS.md).

## Contributing

Contributions are welcome: open an issue or a pull request. Run `npm test` and `npm run test:browser` first, and see [AGENTS.md](AGENTS.md) for the few rules of the repository. A push to `main` is what deploys the site.

## License

Keysmash is released under the [GPLv3](LICENSE).
