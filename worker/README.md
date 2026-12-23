# keysmash worker

The account server of [keysmash.no](https://keysmash.no): login, the one-time purchase **Keysmash Plus** (49 NOK,
lifetime) and what an account with Plus stores (finished games, statistics per key, the user's own packs, the daily
challenge). The game itself is the static site in the repository root and never needs this.

It is a Cloudflare Worker written in Rust, with a D1 database, on the free plan. It answers on three prefixes of the
site's own host; everything else there is the static site:

    keysmash.no/api/*      keysmash.no/auth/*      keysmash.no/stripe/*

Login is OpenID Connect (authorization code with PKCE, RS256 ID token) against `https://login.trygwe.no`, which gives
a random subject and nothing else: no name and no e-mail address. Payment is Stripe Checkout; Stripe has the card and
the e-mail address for the receipt, and this Worker keeps the Checkout Session id, the payment intent id and the amount.

## Layout

| Path | What |
|---|---|
| `crates/core` | Everything that decides something, with no Cloudflare dependency: routing and handlers, OIDC, the Stripe forms and the webhook signature, validation, streaks, and **all SQL**. Compiled and tested natively |
| `crates/worker` | The glue (`workers-rs`): the fetch handler, D1 behind core's `Db` trait, `fetch` behind `Http`, WebCrypto behind `RsaVerify`, random bytes |
| `migrations/` | The D1 schema |
| `scripts/stripe-setup.mjs` | Makes the product, the price and the webhook endpoint at Stripe |

Core sees the world through four small traits (`Db`, `Http`, `RsaVerify`, `Random`) and the time as a number. The tests
(`crates/core/tests/api`) put SQLite in memory behind `Db`, loaded with the real migration, so every SQL statement is
run as written; the login provider and Stripe answer from tables, and RSA is done by the `rsa` crate.

## Routes

All JSON answers carry `cache-control: no-store`. An error is `{ "error": "<code>" }`: 400 (`bad_json`, `bad_run`,
`bad_pack`, `bad_daily`, `bad_day`, `bad_session`, `bad_signature`), 401 `login_required`, 402 `plus_required`,
403 `bad_origin`, 404 `not_found`, 405 `method_not_allowed`, 409 (`already_plus`, `too_many`), 413 `too_large`,
415 `json_required`, 429 `rate_limited`, 500 `internal`, 502 `stripe`, 503 `plus_off`.

Every request under `/api/` and `/auth/logout` that is not a `GET` must carry an `Origin` header that is in
`ALLOWED_ORIGINS`; the cookie alone is not enough. The webhook and the provider's event endpoint prove themselves
with a signature instead.

The session is a random token in the cookie `ks_session` (`HttpOnly; Secure; SameSite=Lax; Path=/`). Only its SHA-256
is stored. It lasts 90 days from its last use (`GET /api/me` renews the cookie once a day).

| Route | What |
|---|---|
| `GET /auth/login?return=/path` | 302 to Trygwe. `return` must be a path of the site starting with a single `/`; anything else becomes `/`. The login state is sealed (HMAC) in the cookie `ks_oidc` for ten minutes |
| `GET /auth/callback` | Validates the ID token, finds or makes the user by `sub`, sets the session cookie, 302 to `PUBLIC_URL + return`. On any failure 302 to `PUBLIC_URL/?login=failed` |
| `POST /auth/logout` | Ends the session here (not at Trygwe). `{ ok: true }` |
| `POST /auth/hendelser` | Deletion events from Trygwe (a signed Security Event Token): the account and everything stored for it is deleted. 202, also when there was nothing to delete; 400 `{ "err": "invalid_request" }` for a token that does not hold |
| `GET /api/me` | Logged out: `{ user: null, plus }`. Logged in: `{ user: { id, plus, plusSince, createdAt, nick }, plus, price: { amount: 4900, currency: "nok" } }`. The outer `plus` is the `PLUS` variable as it is set |
| `DELETE /api/me` | Deletes the account: sessions, games, key statistics, packs, daily results, and the nickname and results on the top lists. The `purchases` row stays for the bookkeeping with `user_id` set to NULL. `{ ok: true }` |
| `POST /api/plus/checkout` | `{ url }` of a Stripe Checkout Session (`mode=payment`). 409 `already_plus`; 503 `plus_off` when `PLUS` is neither `on` nor `preview`. A second request within ten minutes gets the same session (idempotency key) |
| `GET /api/plus/confirm?session=cs_…` | Back from Checkout: asks Stripe about that session and gives Plus if it is this user's, ours, complete and paid. `{ plus: boolean }` |
| `POST /stripe/webhook` | From Stripe, signed. See below |
| `POST /api/runs` | (Plus) A finished game → `{ id }`. Also adds its `keys` to the user's totals per layout |
| `GET /api/runs?limit=50&before=<at>` | (Plus) `{ runs: [...] }`, newest first, without `keys`. `limit` at most 200 |
| `GET /api/stats?layout=qwerty` | (Plus) `{ keys: { "<char>": { hits, misses, ms } }, totals: { runs, chars, timeMs, bestWpm: { "<mode>": n } }, days: [{ day, runs, chars, wpm }] }` |
| `GET /api/packs`, `POST /api/packs` | (Plus) `{ packs: [{ id, name, kind, updatedAt, size }] }`; a new pack → `{ id }`. At most 50 (409 `too_many`) |
| `GET`, `PUT`, `DELETE /api/packs/:id` | (Plus) `{ id, name, kind, content, updatedAt }`; `{ id }`; `{ ok: true }`. Somebody else's pack is a 404 |
| `GET /api/daily` | Everybody: `{ day, seed }`. With Plus also `{ streak, best, done, result }` |
| `POST /api/daily` | (Plus) `{ day, score, wpm, accuracy }` → `{ streak, best, done: true }`. Today's or yesterday's UTC day; the first result of a day stands |
| `GET /api/top?board=sprint:en:60&nick=Anna` | Everybody: `{ board, rows: [{ rank, nick, plus, score, wpm, accuracy }], total, me }`. The first 50 rows; `me` is the row of the player with that nickname (wherever they stand) or `null`. 400 `bad_board` |
| `POST /api/top` | Anybody with a nickname: `{ key?, run }` → `{ board, best, score, rank, total }`, or `{ board: null }` for a run that has no list or cannot have been played. 409 `no_nick` |
| `POST /api/nick` | With or without an account: `{ key?, nick }` → `{ nick }`. `nick: null` takes the nickname away and the player off every list. 400 `bad_nick`, `bad_key`; 409 `nick_taken`; 429 `rate_limited` |

Details worth knowing when writing the pages:

- **A run** is `{ mode ≤24, variant ≤40, layout ≤24, durationMs, score, wpm 0..1000, accuracy 0..1, level, chars, at,
  keys: { "<char>": [hits, misses, totalMs] } }`. At most 150 keys, each one or two UTF-16 units; the body at most
  20 kB. Whole-number fields given with decimals are rounded, not refused. `at` is held to a day from the server's
  clock, and is the server's clock when it is left out. 20 runs a minute per user (429). The 2000 runs stored last are
  kept; the key totals are never reduced.
- **Stats:** `layout` selects the `keys` (without it they are summed over all layouts). `totals` and `days` cover all
  the runs that are kept, whatever their layout. `days` is the last 60 UTC days with activity, oldest first; a day's
  `wpm` is the average of its runs, to one decimal.
- **A pack** is `{ name 1..60 (trimmed), kind "words"|"text"|"code", content 1..20000 UTF-16 units }`. `size` is the
  number of characters of the content.
- **The top lists** need no account and no Plus, only a nickname: 3 to 16 letters, digits, `-` and `_`, one holder
  per nickname whatever the case. A player is the account (when it has a nickname) or else the browser, which makes
  a random `key` (16 to 64 of `A-Za-z0-9_-`) and sends it with every call; only its SHA-256 is stored. An account
  that sends the key of the browser it played in before takes over that browser's nickname and results. `plus` in a
  row is whether the player is an account with Plus now.
- **A list** is `mode:variant` for the games everybody plays alike: `keys:<layout>`, `words:<en|nb>`, `code:<language>`,
  `sprint:<en|nb>:<15|30|60|120>`, `codesprint:<language>:<seconds>` and `daily:<YYYY-MM-DD>`. Practice (`:zen`), the
  weak keys and the player's own texts have none. A player has one row per list: the best score, and on a day's list
  the first result (today's or yesterday's UTC day; the lists of older days are deleted after a week). A row is not
  rewritten sooner than ten seconds after it was last written. Of two equal
  scores the one that came first is ahead.
- **The results are the browser's word.** `POST /api/top` takes the `run` of `POST /api/runs` (without `keys`) and
  keeps off the lists what cannot have happened: more than 260 WPM, a typing test that did not run its whole time or
  whose score is not speed × precision × 10, more characters than the time allows, more than 200 points a character
  in the rain. Nothing more than that is checked, and there is no moderation in the Worker: an offensive nickname is
  removed by hand (`DELETE FROM tops WHERE player = (SELECT id FROM players WHERE nick_key = '…'); DELETE FROM players
  WHERE nick_key = '…';`). At most 300 new players without an account are let in per hour, all together.
- **Daily:** `seed` is FNV-1a (32 bits, offset `0x811c9dc5`, prime `0x01000193`) over the bytes of
  `keysmash-daily:YYYY-MM-DD`. `streak` is the number of consecutive days ending today or yesterday, `best` the
  longest streak ever, `result` is `{ day, score, wpm, accuracy, at }` for today or `null`.

### The webhook and the shared Stripe account

The Stripe account has other products. Everything of ours carries `metadata.product = keysmash-plus` (on the Checkout
Session and on the payment intent, which Stripe copies to the charge), and events about anything else are answered
200 and left alone, without a call to Stripe.

- `checkout.session.completed`, `checkout.session.async_payment_succeeded`: the session is fetched from Stripe again
  (with its charge) and Plus is given when it is ours, complete, paid and not paid back. The purchase is recorded once
  per session id.
- `charge.refunded`: when the charge is paid back in full and is ours (by its metadata, or by its payment intent in
  `purchases`), the purchase is marked `refunded` and the user loses Plus unless another paid purchase of theirs stands.
- An event that changed something is remembered in `stripe_events` in the same transaction, and does nothing the
  second time. A bad signature or a timestamp more than five minutes off is a 400. When Stripe cannot be asked the
  answer is 502 or 503, so the event comes again.

A deleted account that logs in again is a new account without Plus: the purchase is no longer tied to anybody.

## Configuration

Variables, in `wrangler.toml`:

| Variable | Value |
|---|---|
| `ISSUER` | `https://login.trygwe.no` |
| `OIDC_CLIENT_ID` | `keysmash` |
| `PUBLIC_URL` | `https://keysmash.no`: the site and this Worker's own address |
| `ALLOWED_ORIGINS` | The pages that may call with cookies, comma separated |
| `PLUS` | `on`, `preview` (the same for this Worker; the pages hide the purchase from ordinary visitors), anything else is off |
| `STRIPE_PRICE_LOOKUP` | `keysmash_plus_lifetime` |

### Secrets

Worker secrets, set with `npx wrangler secret put <NAME>` and never written to a file in the repository:

| Secret | What |
|---|---|
| `OIDC_CLIENT_SECRET` | The secret of the client `keysmash` at login.trygwe.no |
| `SESSION_SECRET` | Any long random string (`openssl rand -base64 48`). Seals the login state between `/auth/login` and `/auth/callback`. Changing it only breaks logins that are under way |
| `STRIPE_SECRET_KEY` | The Stripe secret key (`sk_test_…` or `sk_live_…`), or a restricted key that may read prices, payment intents and charges and read and write Checkout Sessions |
| `STRIPE_WEBHOOK_SECRET` | The signing secret of the webhook endpoint (`whsec_…`); `scripts/stripe-setup.mjs` writes it to a file |

Without `SESSION_SECRET` or `OIDC_CLIENT_SECRET` the login answers 500; without `STRIPE_SECRET_KEY` Checkout answers
503 `plus_off`; without `STRIPE_WEBHOOK_SECRET` the webhook answers 400.

At login.trygwe.no the client `keysmash` needs the redirect address `https://keysmash.no/auth/callback` and the event
endpoint `https://keysmash.no/auth/hendelser`.

## Build and test

Needs Rust with the target `wasm32-unknown-unknown`, `worker-build` (`cargo install worker-build`) and Node for
wrangler.

```sh
cargo test                      # core: unit tests and the routes against SQLite
cargo clippy --all-targets
npm install                     # wrangler
npm run build                   # cd crates/worker && worker-build --release  ->  crates/worker/build/
npx wrangler deploy --dry-run   # builds and bundles, uploads nothing
```

The release profile is built for size (`opt-level = "z"`, LTO, one codegen unit, stripped, `panic = "abort"`): about
0.5 MB of WebAssembly, 0.2 MB compressed. `worker-build` warns that it cannot read the features of a stripped binary;
that is harmless.

### Running it locally

```sh
printf 'OIDC_CLIENT_SECRET=…\nSESSION_SECRET=…\nSTRIPE_SECRET_KEY=sk_test_…\nSTRIPE_WEBHOOK_SECRET=whsec_…\n' > .dev.vars   # ignored by git
npx wrangler d1 migrations apply keysmash --local
npx wrangler dev --local --var PUBLIC_URL:http://localhost:8787 --var ALLOWED_ORIGINS:http://keysmash.no
```

Because of the routes, `wrangler dev` hands the Worker an `Origin` of its own address as `http://keysmash.no`, which
is why that is the origin to allow locally (never in production). A login needs a client at the provider whose
redirect address is the local one.

## Deploy

1. Make the database once, in the EU, and put its id in `wrangler.toml` (`database_id`):
   `npx wrangler d1 create keysmash --jurisdiction=eu`
2. Apply the schema: `npx wrangler d1 migrations apply keysmash --remote`
3. Set the four secrets (above). For Stripe, start in test mode (below).
4. `npx wrangler deploy` (it runs the build). The routes need the zone `keysmash.no` in the same Cloudflare account.
5. Check: `curl https://keysmash.no/api/me` → `{"plus":"preview","user":null}`, and
   `curl https://keysmash.no/api/daily`.

## From test to live

`PLUS = "preview"` is the state to test in: everything works, and the pages do not show the purchase to ordinary
visitors.

1. **Test mode.** With a test key in a file:
   `node scripts/stripe-setup.mjs --key-file <file with sk_test_…> --out <env file>`.
   It makes the product "Keysmash Plus", the price (4900 øre NOK, once, tax included, lookup key
   `keysmash_plus_lifetime`) and the webhook endpoint `https://keysmash.no/stripe/webhook` for the three event types,
   and writes `STRIPE_WEBHOOK_SECRET=…` to the env file (mode 600). It prints no secret and can be run again; it finds
   what it made by `metadata.product = keysmash-plus` and touches nothing else on the account.
2. Set `STRIPE_SECRET_KEY` (the test key) and `STRIPE_WEBHOOK_SECRET` (from the env file) as Worker secrets.
3. Buy with a test card (`4242 4242 4242 4242`): back on the site `/api/plus/confirm` gives Plus at once, and the
   webhook records the same purchase. Refund the payment in the Stripe dashboard: Plus goes away. Try a promotion code.
4. **Live mode.** Run the script again with the live key and another `--out` file, and replace the two Worker secrets
   with the live ones. Purchases made in test mode stay in `purchases` and their users keep Plus: clear them first if
   that matters (`UPDATE users SET plus_since = NULL; DELETE FROM purchases; DELETE FROM stripe_events;`).
5. Set `PLUS = "on"` in `wrangler.toml` and deploy. To stop selling, set it to anything else: Checkout answers 503 and
   those who have Plus keep it.

## Privacy

No names, e-mail addresses or IP addresses are stored, except the nickname a player chose to be shown under on the
top lists, which is public (and with it the best result per list). Of a browser without an account only the hash of
its key is stored. Workers Logs are off (`[observability] enabled = false`),
so Cloudflare keeps no line per request either. What the Worker logs itself is a failure's own text, never a request,
a cookie or a body.
