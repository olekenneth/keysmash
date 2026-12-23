//! What an account with Plus stores: finished games and the statistics made from them, the user's own packs, and the
//! results of the daily challenge. Everything is validated here before it reaches the database.

use serde_json::{Map, Value, json};

use crate::db::{Db, Row, Stmt, all, batch, exec, first};
use crate::http::{Error, Result};
use crate::util::{DAY_MS, Random, day_number, day_string, parse_day, random_token};
use crate::vals;

pub const MAX_RUNS: i64 = 2000;
pub const MAX_KEYS: usize = 150;
pub const MAX_PACKS: i64 = 50;
pub const MAX_PACK_CONTENT: usize = 20_000;
/// Finished games a user may store in a minute.
pub const RUNS_PER_MINUTE: i64 = 20;
const STATS_DAYS: i64 = 60;

/// A string field of at most `max` characters.
fn text(v: &Value, key: &str, max: usize) -> Option<String> {
    let s = v.get(key)?.as_str()?;
    (s.chars().count() <= max).then(|| s.to_string())
}

/// A number field within `min..=max`.
fn number(v: &Value, key: &str, min: f64, max: f64) -> Option<f64> {
    v.get(key)?.as_f64().filter(|n| n.is_finite() && *n >= min && *n <= max)
}

/// A whole number field within `min..=max`. A number with decimals is rounded, not refused.
fn whole(v: &Value, key: &str, min: f64, max: f64) -> Option<i64> {
    number(v, key, min, max).map(|n| n.round() as i64)
}

/// A finished game, as stored.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    pub mode: String,
    pub variant: String,
    pub layout: String,
    pub duration_ms: i64,
    pub score: i64,
    pub wpm: f64,
    pub accuracy: f64,
    pub level: i64,
    pub chars: i64,
    pub at: i64,
    /// `{ "<char>": [hits, misses, totalMs] }`, checked and with whole numbers.
    pub keys: Map<String, Value>,
}

fn parse_keys(v: Option<&Value>) -> Option<Map<String, Value>> {
    let Some(v) = v else {
        return Some(Map::new());
    };
    let given = v.as_object()?;
    if given.len() > MAX_KEYS {
        return None;
    }
    let mut out = Map::new();
    for (k, counts) in given {
        // One key of the keyboard: a character, or two UTF-16 units for one outside the basic plane or with an accent.
        if !(1..=2).contains(&k.encode_utf16().count()) || k.contains('\0') {
            return None;
        }
        let counts = counts.as_array().filter(|a| a.len() == 3)?;
        let n = |i: usize, max: f64| counts[i].as_f64().filter(|n| n.is_finite() && *n >= 0.0 && *n <= max).map(|n| n.round() as i64);
        out.insert(k.clone(), json!([n(0, 1e6)?, n(1, 1e6)?, n(2, 1e9)?]));
    }
    Some(out)
}

/// A finished game from a request body. `at` is the player's clock; it is held to a day from ours.
pub fn parse_run(v: &Value, now: i64) -> Result<Run> {
    let parse = || -> Option<Run> {
        let at = match v.get("at") {
            None | Some(Value::Null) => now,
            Some(at) => (at.as_f64().filter(|n| n.is_finite())?.round() as i64).clamp(now - DAY_MS, now + DAY_MS),
        };
        Some(Run {
            mode: text(v, "mode", 24)?,
            variant: text(v, "variant", 40)?,
            layout: text(v, "layout", 24)?,
            duration_ms: whole(v, "durationMs", 0.0, DAY_MS as f64)?,
            score: whole(v, "score", 0.0, 1e9)?,
            wpm: number(v, "wpm", 0.0, 1000.0)?,
            accuracy: number(v, "accuracy", 0.0, 1.0)?,
            level: whole(v, "level", 0.0, 1e6)?,
            chars: whole(v, "chars", 0.0, 1e6)?,
            at,
            keys: parse_keys(v.get("keys"))?,
        })
    };
    parse().ok_or(Error::Http(400, "bad_run"))
}

/// Stores a finished game, adds its keys to the user's totals per layout, and keeps the `MAX_RUNS` that were stored
/// last (by our clock, so a game is never dropped by the request that stores it).
pub async fn add_run(db: &impl Db, rng: &impl Random, user_id: &str, run: &Run, now: i64) -> Result<String> {
    let recent = first(db, "SELECT COUNT(*) AS n FROM runs WHERE user_id = ?1 AND created_at > ?2", vals![user_id, now - 60_000]).await?;
    if recent.is_some_and(|r| r.int("n") >= RUNS_PER_MINUTE) {
        return Err(Error::Http(429, "rate_limited"));
    }
    let id = format!("r_{}", random_token(rng, 12));
    let keys = Value::Object(run.keys.clone()).to_string();
    let mut statements: Vec<Stmt> = vec![(
        "INSERT INTO runs (id, user_id, at, created_at, mode, variant, layout, duration_ms, score, wpm, accuracy, level, chars, keys) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        vals![
            id.as_str(),
            user_id,
            run.at,
            now,
            &run.mode,
            &run.variant,
            &run.layout,
            run.duration_ms,
            run.score,
            run.wpm,
            run.accuracy,
            run.level,
            run.chars,
            keys.as_str()
        ],
    )];
    if !run.keys.is_empty() {
        // One statement for all the keys of the game. "WHERE true" is what lets SQLite tell the upsert from a join.
        statements.push((
            "INSERT INTO key_stats (user_id, layout, ch, hits, misses, total_ms) SELECT ?1, ?2, key, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?3) WHERE true ON CONFLICT (user_id, layout, ch) DO UPDATE SET hits = hits + excluded.hits, misses = misses + excluded.misses, total_ms = total_ms + excluded.total_ms",
            vals![user_id, &run.layout, keys],
        ));
    }
    statements.push((
        "DELETE FROM runs WHERE id IN (SELECT id FROM runs WHERE user_id = ?1 ORDER BY created_at DESC, at DESC, id DESC LIMIT -1 OFFSET ?2)",
        vals![user_id, MAX_RUNS],
    ));
    batch(db, statements).await?;
    Ok(id)
}

fn run_json(r: &Row) -> Value {
    json!({
        "id": r.text("id"), "mode": r.text("mode"), "variant": r.text("variant"), "layout": r.text("layout"), "durationMs": r.int("duration_ms"),
        "score": r.int("score"), "wpm": r.real("wpm"), "accuracy": r.real("accuracy"), "level": r.int("level"), "chars": r.int("chars"), "at": r.int("at"),
    })
}

/// The user's games, newest first, without their keys. `before` is the `at` of the last one already shown.
pub async fn list_runs(db: &impl Db, user_id: &str, limit: i64, before: Option<i64>) -> Result<Vec<Value>> {
    let rows = all(
        db,
        "SELECT id, mode, variant, layout, duration_ms, score, wpm, accuracy, level, chars, at FROM runs WHERE user_id = ?1 AND (?2 IS NULL OR at < ?2) ORDER BY at DESC, id DESC LIMIT ?3",
        vals![user_id, before, limit.clamp(1, 200)],
    )
    .await?;
    Ok(rows.iter().map(run_json).collect())
}

/// The statistics page: the keys of one layout (of all layouts without one), and totals and days over all the games kept.
pub async fn stats(db: &impl Db, user_id: &str, layout: Option<&str>) -> Result<Value> {
    let mut keys = Map::new();
    for r in all(
        db,
        "SELECT ch, SUM(hits) AS hits, SUM(misses) AS misses, SUM(total_ms) AS ms FROM key_stats WHERE user_id = ?1 AND (?2 IS NULL OR layout = ?2) GROUP BY ch",
        vals![user_id, layout],
    )
    .await?
    {
        keys.insert(r.text("ch"), json!({ "hits": r.int("hits"), "misses": r.int("misses"), "ms": r.int("ms") }));
    }
    let totals = first(
        db,
        "SELECT COUNT(*) AS runs, COALESCE(SUM(chars), 0) AS chars, COALESCE(SUM(duration_ms), 0) AS time_ms FROM runs WHERE user_id = ?1",
        vals![user_id],
    )
    .await?;
    let mut best = Map::new();
    for r in all(db, "SELECT mode, MAX(wpm) AS wpm FROM runs WHERE user_id = ?1 GROUP BY mode", vals![user_id]).await? {
        best.insert(r.text("mode"), json!(r.real("wpm")));
    }
    let mut days: Vec<Value> = all(
        db,
        "SELECT strftime('%Y-%m-%d', at / 1000, 'unixepoch') AS day, COUNT(*) AS runs, SUM(chars) AS chars, ROUND(AVG(wpm), 1) AS wpm FROM runs WHERE user_id = ?1 GROUP BY 1 ORDER BY 1 DESC LIMIT ?2",
        vals![user_id, STATS_DAYS],
    )
    .await?
    .iter()
    .map(|r| json!({ "day": r.text("day"), "runs": r.int("runs"), "chars": r.int("chars"), "wpm": r.real("wpm") }))
    .collect();
    days.reverse();
    let (runs, chars, time_ms) = totals.map_or((0, 0, 0), |t| (t.int("runs"), t.int("chars"), t.int("time_ms")));
    Ok(json!({ "keys": keys, "totals": { "runs": runs, "chars": chars, "timeMs": time_ms, "bestWpm": best }, "days": days }))
}

/// A pack of the user's own material to practise on.
#[derive(Debug, Clone, PartialEq)]
pub struct Pack {
    pub name: String,
    pub kind: String,
    pub content: String,
}

pub fn parse_pack(v: &Value) -> Result<Pack> {
    let parse = || -> Option<Pack> {
        let name = v.get("name")?.as_str()?.trim().to_string();
        let kind = v.get("kind")?.as_str().filter(|k| matches!(*k, "words" | "text" | "code"))?.to_string();
        let content = v.get("content")?.as_str()?.to_string();
        let ok = (1..=60).contains(&name.chars().count()) && !content.is_empty() && content.encode_utf16().count() <= MAX_PACK_CONTENT;
        ok.then_some(Pack { name, kind, content })
    };
    parse().ok_or(Error::Http(400, "bad_pack"))
}

/// A pack id as it may stand in a path.
pub fn pack_id_ok(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub async fn list_packs(db: &impl Db, user_id: &str) -> Result<Vec<Value>> {
    let rows = all(db, "SELECT id, name, kind, updated_at, LENGTH(content) AS size FROM packs WHERE user_id = ?1 ORDER BY updated_at DESC, id", vals![user_id])
        .await?;
    Ok(rows
        .iter()
        .map(|r| json!({ "id": r.text("id"), "name": r.text("name"), "kind": r.text("kind"), "updatedAt": r.int("updated_at"), "size": r.int("size") }))
        .collect())
}

pub async fn get_pack(db: &impl Db, user_id: &str, id: &str) -> Result<Value> {
    let r = first(db, "SELECT id, name, kind, content, updated_at FROM packs WHERE id = ?1 AND user_id = ?2", vals![id, user_id])
        .await?
        .ok_or(Error::Http(404, "not_found"))?;
    Ok(json!({ "id": r.text("id"), "name": r.text("name"), "kind": r.text("kind"), "content": r.text("content"), "updatedAt": r.int("updated_at") }))
}

/// A new pack, unless the user already has `MAX_PACKS` (counted in the same statement).
pub async fn create_pack(db: &impl Db, rng: &impl Random, user_id: &str, pack: &Pack, now: i64) -> Result<String> {
    let id = format!("p_{}", random_token(rng, 12));
    let made = exec(
        db,
        "INSERT INTO packs (id, user_id, name, kind, content, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6 WHERE (SELECT COUNT(*) FROM packs WHERE user_id = ?2) < ?7",
        vals![id.as_str(), user_id, &pack.name, &pack.kind, &pack.content, now, MAX_PACKS],
    )
    .await?;
    if made == 0 {
        return Err(Error::Http(409, "too_many"));
    }
    Ok(id)
}

pub async fn update_pack(db: &impl Db, user_id: &str, id: &str, pack: &Pack, now: i64) -> Result<()> {
    let changed = exec(
        db,
        "UPDATE packs SET name = ?3, kind = ?4, content = ?5, updated_at = ?6 WHERE id = ?1 AND user_id = ?2",
        vals![id, user_id, &pack.name, &pack.kind, &pack.content, now],
    )
    .await?;
    if changed == 0 { Err(Error::Http(404, "not_found")) } else { Ok(()) }
}

pub async fn delete_pack(db: &impl Db, user_id: &str, id: &str) -> Result<()> {
    let changed = exec(db, "DELETE FROM packs WHERE id = ?1 AND user_id = ?2", vals![id, user_id]).await?;
    if changed == 0 { Err(Error::Http(404, "not_found")) } else { Ok(()) }
}

/// The seed of a day's challenge: FNV-1a (32 bits) over "keysmash-daily:YYYY-MM-DD". Everybody gets the same.
pub fn daily_seed(day: &str) -> u32 {
    format!("keysmash-daily:{day}").bytes().fold(0x811c_9dc5u32, |h, b| (h ^ b as u32).wrapping_mul(0x0100_0193))
}

/// The streak that is running (consecutive days ending today or yesterday) and the longest one ever.
pub fn streaks(days: &[i64], today: i64) -> (i64, i64) {
    let mut sorted = days.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let (mut best, mut run, mut current) = (0, 0, 0);
    for (i, day) in sorted.iter().enumerate() {
        run = if i > 0 && sorted[i - 1] + 1 == *day { run + 1 } else { 1 };
        best = best.max(run);
        if *day == today || *day == today - 1 {
            current = run;
        }
    }
    (current, best)
}

async fn daily_streaks(db: &impl Db, user_id: &str, today: i64) -> Result<(i64, i64)> {
    let rows = all(db, "SELECT day FROM daily WHERE user_id = ?1 ORDER BY day DESC LIMIT 4000", vals![user_id]).await?;
    let days: Vec<i64> = rows.iter().filter_map(|r| parse_day(&r.text("day"))).collect();
    Ok(streaks(&days, today))
}

/// What everybody gets: the day and its seed.
pub fn daily_public(now: i64) -> Value {
    let day = day_string(day_number(now));
    json!({ "day": day, "seed": daily_seed(&day) })
}

/// What an account with Plus gets besides: its streak, and today's result when there is one.
pub async fn daily_state(db: &impl Db, user_id: &str, now: i64) -> Result<Value> {
    let today = day_number(now);
    let (streak, best) = daily_streaks(db, user_id, today).await?;
    let result = first(db, "SELECT day, score, wpm, accuracy, at FROM daily WHERE user_id = ?1 AND day = ?2", vals![user_id, day_string(today)])
        .await?
        .map(|r| json!({ "day": r.text("day"), "score": r.int("score"), "wpm": r.real("wpm"), "accuracy": r.real("accuracy"), "at": r.int("at") }));
    Ok(json!({ "streak": streak, "best": best, "done": result.is_some(), "result": result }))
}

/// Stores a result of the daily challenge for today or yesterday (UTC). The first result of a day stands.
pub async fn add_daily(db: &impl Db, user_id: &str, v: &Value, now: i64) -> Result<Value> {
    let today = day_number(now);
    let day = v.get("day").and_then(Value::as_str).and_then(parse_day).ok_or(Error::Http(400, "bad_daily"))?;
    let (Some(score), Some(wpm), Some(accuracy)) = (whole(v, "score", 0.0, 1e9), number(v, "wpm", 0.0, 1000.0), number(v, "accuracy", 0.0, 1.0)) else {
        return Err(Error::Http(400, "bad_daily"));
    };
    if day != today && day != today - 1 {
        return Err(Error::Http(400, "bad_day"));
    }
    exec(
        db,
        "INSERT INTO daily (user_id, day, score, wpm, accuracy, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (user_id, day) DO NOTHING",
        vals![user_id, day_string(day), score, wpm, accuracy, now],
    )
    .await?;
    let (streak, best) = daily_streaks(db, user_id, today).await?;
    Ok(json!({ "streak": streak, "best": best, "done": true }))
}
