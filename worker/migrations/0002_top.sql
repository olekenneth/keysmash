-- The top lists. A player is on them only after choosing a nickname to be shown under; it is the one name stored
-- here, and it is public. A player is an account (the user's id) or a browser without one ("a_" and the SHA-256 of a
-- random key that browser made and keeps).

CREATE TABLE players (
  id TEXT PRIMARY KEY,                       -- users.id, or a_<hash> for a browser without an account
  nick TEXT NOT NULL,                        -- as shown
  nick_key TEXT NOT NULL UNIQUE,             -- lowercased: one holder per nickname
  created_at INTEGER NOT NULL
);
CREATE INDEX players_created ON players (created_at);

-- One row per player and list: the best result (on a day's list: the first one).
CREATE TABLE tops (
  board TEXT NOT NULL,                       -- "sprint:en:60", "words:nb", "daily:2026-12-23", ...
  player TEXT NOT NULL,
  score INTEGER NOT NULL,
  wpm REAL NOT NULL,
  accuracy REAL NOT NULL,
  at INTEGER NOT NULL,                       -- our clock: of two equal scores the first one is ahead
  PRIMARY KEY (board, player)
) WITHOUT ROWID;
CREATE INDEX tops_board ON tops (board, score DESC, at, player);
CREATE INDEX tops_player ON tops (player);
