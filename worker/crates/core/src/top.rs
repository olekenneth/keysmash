//! The top lists: the best result of each player on each list, for everybody to read. A player is on them only after
//! choosing a nickname, with or without an account; an account with Plus gets a mark next to its name.
//!
//! The results are what the player's browser says they were. What cannot have happened is kept off the lists
//! (`plausible`), but nothing here can tell a careful cheat from a fast typist.

use serde_json::{Value, json};

use crate::data::Run;
use crate::db::{Db, Row, Stmt, all, db_err, exec, first};
use crate::http::{Error, Result};
use crate::store::User;
use crate::util::{day_number, day_string, parse_day, sha256_hex};
use crate::vals;

/// The rows of a list that are shown.
pub const TOP_ROWS: i64 = 50;
/// Faster than anybody types for a whole run.
pub const MAX_WPM: f64 = 260.0;
/// New players without an account in an hour, all together: a brake on somebody filling the lists with names.
pub const NEW_PLAYERS_PER_HOUR: i64 = 300;
/// How long the list of a day's challenge is kept.
pub const DAILY_KEEP_DAYS: i64 = 7;
/// A player's row on a list is not written again sooner than this: no run that counts is that short.
pub const REWRITE_MS: i64 = 10_000;

const LAYOUTS: [&str; 8] = ["qwerty", "qwerty-no", "qwertz", "azerty", "dvorak", "colemak", "colemak-dh", "workman"];
const WORDS: [&str; 2] = ["en", "nb"];
const CODE: [&str; 4] = ["javascript", "python", "rust", "go"];
const SECONDS: [i64; 4] = [15, 30, 60, 120];

/// A list, taken apart.
#[derive(Debug, Clone, PartialEq)]
pub struct Board {
    pub key: String,
    /// The length of a typing test; None for a game of rain.
    pub seconds: Option<i64>,
    /// The day of a day's challenge.
    pub day: Option<i64>,
}

/// The list a game of this mode and variant belongs on. Only the games that everybody can play alike have one: not
/// practice (":zen"), not the weak keys and not the player's own texts, whose names would otherwise be shown.
pub fn board_of(mode: &str, variant: &str) -> Option<Board> {
    let timed = |list: &[&str]| -> Option<i64> {
        let (what, seconds) = variant.split_once(':')?;
        let seconds = SECONDS.iter().copied().find(|s| s.to_string() == seconds)?;
        list.contains(&what).then_some(seconds)
    };
    let (seconds, day) = match mode {
        "keys" => (LAYOUTS.contains(&variant).then_some(None)?, None),
        "words" => (WORDS.contains(&variant).then_some(None)?, None),
        "code" => (CODE.contains(&variant).then_some(None)?, None),
        "sprint" => (Some(timed(&WORDS)?), None),
        "codesprint" => (Some(timed(&CODE)?), None),
        "daily" => (Some(60), Some(parse_day(variant)?)),
        _ => return None,
    };
    Some(Board { key: format!("{mode}:{variant}"), seconds, day })
}

/// A list by its key, as it stands in an address.
pub fn parse_board(key: &str) -> Option<Board> {
    let (mode, variant) = key.split_once(':')?;
    board_of(mode, variant)
}

/// Could this game have been played? A typing test runs its whole time and its score follows from speed and
/// precision; in the rain a character gives at most 160 points (and a golden drop a little for the others).
pub fn plausible(run: &Run, board: &Board) -> bool {
    let minutes = run.duration_ms as f64 / 60_000.0;
    if run.chars < 1 || run.wpm > MAX_WPM || (run.chars as f64) > MAX_WPM * 5.0 * minutes + 10.0 {
        return false;
    }
    match board.seconds {
        Some(seconds) => {
            (run.duration_ms - seconds * 1000).abs() <= 100
                && (run.score as f64 - run.wpm * run.accuracy * 10.0).abs() <= 2.5
                && (run.chars as f64 - run.wpm * 5.0 * minutes).abs() <= 3.0
        }
        None => run.duration_ms >= 1000 && run.score <= run.chars * 200 + 500,
    }
}

/// A nickname as it is stored: 3 to 16 letters, digits, "_" and "-". None for anything else.
pub fn clean_nick(nick: &str) -> Option<String> {
    let nick = nick.trim();
    let ok = (3..=16).contains(&nick.chars().count()) && nick.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-');
    ok.then(|| nick.to_string())
}

/// The player a browser without an account is: only the hash of its key is stored.
pub fn anon_id(key: Option<&str>) -> Option<String> {
    let key = key.filter(|k| (16..=64).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))?;
    Some(format!("a_{}", &sha256_hex(key)[..32]))
}

fn key_of(v: &Value) -> Option<&str> {
    v.get("key").and_then(Value::as_str)
}

pub async fn nick_of(db: &impl Db, player: &str) -> Result<Option<String>> {
    Ok(first(db, "SELECT nick FROM players WHERE id = ?1", vals![player]).await?.map(|r| r.text("nick")))
}

/// Chooses, changes or (with no nickname) takes away the nickname of the account, or of the browser whose key is
/// given. Taking it away removes the player from every list. An account that gives the key of the browser it played
/// in before takes over that browser's name and results.
pub async fn set_nick(db: &impl Db, user: Option<&User>, v: &Value, now: i64) -> Result<Value> {
    let anon = anon_id(key_of(v));
    let id = match user {
        Some(user) => user.id.clone(),
        None => anon.clone().ok_or(Error::Http(400, "bad_key"))?,
    };
    let wanted = match v.get("nick") {
        None | Some(Value::Null) => None,
        Some(n) => Some(n.as_str().and_then(clean_nick).ok_or(Error::Http(400, "bad_nick"))?),
    };
    let Some(nick) = wanted else {
        db.batch(vec![("DELETE FROM tops WHERE player = ?1", vals![id.as_str()]), ("DELETE FROM players WHERE id = ?1", vals![id])]).await.map_err(db_err)?;
        return Ok(json!({ "nick": null }));
    };
    let nick_key = nick.to_lowercase();
    // The browser this account played in before, when it is somebody else than the account itself.
    let old = anon.filter(|a| user.is_some() && *a != id);
    if let Some(holder) = first(db, "SELECT id FROM players WHERE nick_key = ?1", vals![nick_key.as_str()]).await?.map(|r| r.text("id"))
        && holder != id
        && Some(&holder) != old.as_ref()
    {
        return Err(Error::Http(409, "nick_taken"));
    }
    if user.is_none() && nick_of(db, &id).await?.is_none() {
        let new = first(db, "SELECT COUNT(*) AS n FROM players WHERE created_at > ?1 AND id LIKE 'a\\_%' ESCAPE '\\'", vals![now - 3_600_000]).await?;
        if new.is_some_and(|r| r.int("n") >= NEW_PLAYERS_PER_HOUR) {
            return Err(Error::Http(429, "rate_limited"));
        }
    }
    let mut statements: Vec<Stmt> = Vec::new();
    if let Some(old) = &old {
        statements.push(("DELETE FROM players WHERE id = ?1", vals![old]));
        // Where both have a result on a list, the account's own stands.
        statements.push(("UPDATE OR IGNORE tops SET player = ?2 WHERE player = ?1", vals![old, id.as_str()]));
        statements.push(("DELETE FROM tops WHERE player = ?1", vals![old]));
    }
    statements.push((
        "INSERT INTO players (id, nick, nick_key, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (id) DO UPDATE SET nick = excluded.nick, nick_key = excluded.nick_key",
        vals![id, nick.as_str(), nick_key, now],
    ));
    // Two players who chose the same nickname at once: the index decides.
    db.batch(statements).await.map_err(|e| if e.contains("UNIQUE") { Error::Http(409, "nick_taken") } else { db_err(e) })?;
    Ok(json!({ "nick": nick }))
}

/// The player a result is from: the account when it has a nickname, otherwise the browser when it has one.
async fn player(db: &impl Db, user: Option<&User>, v: &Value) -> Result<Option<String>> {
    for id in [user.map(|u| u.id.clone()), anon_id(key_of(v))].into_iter().flatten() {
        if nick_of(db, &id).await?.is_some() {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

async fn rank(db: &impl Db, board: &str, mine: &Row) -> Result<i64> {
    let ahead = first(
        db,
        "SELECT COUNT(*) AS n FROM tops WHERE board = ?1 AND (score > ?2 OR (score = ?2 AND (at < ?3 OR (at = ?3 AND player < ?4))))",
        vals![board, mine.int("score"), mine.int("at"), mine.text("player")],
    )
    .await?;
    Ok(ahead.map_or(0, |r| r.int("n")) + 1)
}

async fn total(db: &impl Db, board: &str) -> Result<i64> {
    Ok(first(db, "SELECT COUNT(*) AS n FROM tops WHERE board = ?1", vals![board]).await?.map_or(0, |r| r.int("n")))
}

/// A finished game for the lists. The answer says which list it belongs on (null: none, or it could not have been
/// played), whether it is the player's best there, and where the player now stands.
pub async fn submit(db: &impl Db, user: Option<&User>, v: &Value, run: &Run, now: i64) -> Result<Value> {
    // What has no list is answered before the database is asked anything.
    let today = day_number(now);
    let board = board_of(&run.mode, &run.variant).filter(|b| plausible(run, b) && b.day.is_none_or(|d| d == today || d == today - 1));
    let Some(board) = board else {
        return Ok(json!({ "board": null }));
    };
    let Some(player) = player(db, user, v).await? else {
        return Err(Error::Http(409, "no_nick"));
    };
    let values = vals![board.key.as_str(), player.as_str(), run.score, run.wpm, run.accuracy, now];
    let changed = if board.day.is_some() {
        // The same text for everybody, so the first result of the day stands.
        let made = exec(
            db,
            "INSERT INTO tops (board, player, score, wpm, accuracy, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (board, player) DO NOTHING",
            values,
        )
        .await?;
        if made > 0 {
            let oldest = format!("daily:{}", day_string(today - DAILY_KEEP_DAYS));
            exec(db, "DELETE FROM tops WHERE board >= 'daily:' AND board < ?1", vals![oldest]).await?;
        }
        made
    } else {
        exec(
            db,
            "INSERT INTO tops (board, player, score, wpm, accuracy, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (board, player) DO UPDATE SET score = excluded.score, wpm = excluded.wpm, accuracy = excluded.accuracy, at = excluded.at WHERE excluded.score > tops.score AND excluded.at - tops.at >= ?7",
            [values, vals![REWRITE_MS]].concat(),
        )
        .await?
    };
    let mine = first(db, "SELECT player, score, at FROM tops WHERE board = ?1 AND player = ?2", vals![board.key.as_str(), player])
        .await?
        .ok_or_else(|| Error::Internal("result vanished".into()))?;
    Ok(
        json!({ "board": board.key, "best": changed > 0, "score": mine.int("score"), "rank": rank(db, &board.key, &mine).await?, "total": total(db, &board.key).await? }),
    )
}

const ROW: &str = "SELECT t.player, p.nick, t.score, t.wpm, t.accuracy, t.at, u.plus_since IS NOT NULL AS plus FROM tops t JOIN players p ON p.id = t.player LEFT JOIN users u ON u.id = t.player";

fn row_json(r: &Row, rank: i64) -> Value {
    json!({ "rank": rank, "nick": r.text("nick"), "plus": r.int("plus") != 0, "score": r.int("score"), "wpm": r.real("wpm"), "accuracy": r.real("accuracy") })
}

/// A list: its first `TOP_ROWS` rows, how many players are on it, and where the player with `nick` stands.
pub async fn list(db: &impl Db, board: &Board, nick: Option<&str>) -> Result<Value> {
    let rows = all(db, &format!("{ROW} WHERE t.board = ?1 ORDER BY t.score DESC, t.at, t.player LIMIT ?2"), vals![board.key.as_str(), TOP_ROWS]).await?;
    let rows: Vec<Value> = rows.iter().enumerate().map(|(i, r)| row_json(r, i as i64 + 1)).collect();
    let mut me = Value::Null;
    if let Some(nick_key) = nick.and_then(clean_nick).map(|n| n.to_lowercase())
        && let Some(mine) = first(db, &format!("{ROW} WHERE t.board = ?1 AND p.nick_key = ?2"), vals![board.key.as_str(), nick_key]).await?
    {
        me = row_json(&mine, rank(db, &board.key, &mine).await?);
    }
    Ok(json!({ "board": board.key, "rows": rows, "total": total(db, &board.key).await?, "me": me }))
}
