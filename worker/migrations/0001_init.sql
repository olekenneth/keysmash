-- Accounts and Keysmash Plus for keysmash.no. Times are epoch milliseconds.
--
-- What is NOT here: names, e-mail addresses, IP addresses (0002 adds one name: the nickname a player chose to show). A user is a random id; the login provider gives a random
-- subject and nothing else. Card data and the e-mail address for the receipt are at Stripe only.

CREATE TABLE users (
  id TEXT PRIMARY KEY,                       -- random, opaque
  sub TEXT NOT NULL UNIQUE,                  -- the subject at login.trygwe.no
  created_at INTEGER NOT NULL,
  plus_since INTEGER                         -- NULL: no Plus
);

-- A session is a random token in an HttpOnly cookie; only its SHA-256 is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires_at);

-- One row per paid Checkout Session. Kept for the bookkeeping when the account is deleted, with user_id set to NULL.
CREATE TABLE purchases (
  id TEXT PRIMARY KEY,                       -- the Checkout Session id (cs_...)
  user_id TEXT,
  payment_intent TEXT,                       -- NULL when nothing was charged (a code for the whole price)
  amount INTEGER NOT NULL,                   -- in the smallest unit (øre)
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('paid', 'refunded')),
  at INTEGER NOT NULL
);
CREATE INDEX purchases_user ON purchases (user_id);
CREATE INDEX purchases_intent ON purchases (payment_intent);

-- The Stripe events that changed something here, so the same event does nothing the second time.
CREATE TABLE stripe_events (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

-- One row per finished game (Plus). `at` is the player's clock, held to a day from ours; `created_at` is ours.
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  mode TEXT NOT NULL,
  variant TEXT NOT NULL,
  layout TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  score INTEGER NOT NULL,
  wpm REAL NOT NULL,
  accuracy REAL NOT NULL,
  level INTEGER NOT NULL,
  chars INTEGER NOT NULL,
  keys TEXT NOT NULL                         -- JSON: { "<char>": [hits, misses, totalMs] }
);
CREATE INDEX runs_user_at ON runs (user_id, at, id);
CREATE INDEX runs_user_created ON runs (user_id, created_at, at, id);

-- The keys of every run added up, per user, keyboard layout and character.
CREATE TABLE key_stats (
  user_id TEXT NOT NULL,
  layout TEXT NOT NULL,
  ch TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  misses INTEGER NOT NULL DEFAULT 0,
  total_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, layout, ch)
) WITHOUT ROWID;

-- The user's own word lists, texts and code to practise on.
CREATE TABLE packs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('words', 'text', 'code')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX packs_user ON packs (user_id, updated_at);

-- The daily challenge: one result per user per UTC day; the first one stands.
CREATE TABLE daily (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,                         -- YYYY-MM-DD (UTC)
  score INTEGER NOT NULL,
  wpm REAL NOT NULL,
  accuracy REAL NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
) WITHOUT ROWID;
