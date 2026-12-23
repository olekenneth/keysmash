//! Users, sessions and purchases in the database (migrations/). Times are epoch milliseconds.

use crate::db::{Db, Row, Stmt, batch, exec, first};
use crate::http::Result;
use crate::stripe::Session;
use crate::util::{DAY_MS, Random, random_token, sha256_hex};
use crate::vals;

pub const SESSION_MS: i64 = 90 * DAY_MS;
/// Events at Stripe are sent again for three days at most; a month is more than enough to remember them.
const EVENT_MS: i64 = 30 * DAY_MS;

#[derive(Debug, Clone, PartialEq)]
pub struct User {
    pub id: String,
    pub created_at: i64,
    /// When the user got Plus; None without it.
    pub plus_since: Option<i64>,
}

impl User {
    pub fn plus(&self) -> bool {
        self.plus_since.is_some()
    }
}

fn user_of(r: &Row) -> User {
    User { id: r.text("id"), created_at: r.int("created_at"), plus_since: r.opt_int("plus_since") }
}

/// The user behind a subject at the provider; made on the first login.
pub async fn user_for_sub(db: &impl Db, rng: &impl Random, sub: &str, now: i64) -> Result<User> {
    let id = format!("u_{}", random_token(rng, 16));
    // Two first logins at once: the one that got the row decides.
    exec(db, "INSERT INTO users (id, sub, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (sub) DO NOTHING", vals![id, sub, now]).await?;
    first(db, "SELECT id, created_at, plus_since FROM users WHERE sub = ?1", vals![sub])
        .await?
        .map(|r| user_of(&r))
        .ok_or_else(|| crate::http::Error::Internal("user vanished".into()))
}

pub async fn get_user(db: &impl Db, id: &str) -> Result<Option<User>> {
    Ok(first(db, "SELECT id, created_at, plus_since FROM users WHERE id = ?1", vals![id]).await?.map(|r| user_of(&r)))
}

pub async fn user_id_for_sub(db: &impl Db, sub: &str) -> Result<Option<String>> {
    Ok(first(db, "SELECT id FROM users WHERE sub = ?1", vals![sub]).await?.map(|r| r.text("id")))
}

/// A new session: the token goes to the browser, its hash is stored. Sessions that have run out are removed on the way.
pub async fn create_session(db: &impl Db, rng: &impl Random, user_id: &str, now: i64) -> Result<String> {
    let token = random_token(rng, 32);
    batch(
        db,
        vec![
            ("DELETE FROM sessions WHERE expires_at < ?1", vals![now]),
            (
                "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)",
                vals![sha256_hex(&token), user_id, now, now + SESSION_MS],
            ),
        ],
    )
    .await?;
    Ok(token)
}

/// The user of a session, and whether the session was just given ninety new days (once a day while it is in use).
pub async fn user_for_session(db: &impl Db, token: Option<&str>, now: i64) -> Result<Option<(User, bool)>> {
    let Some(token) = token.filter(|t| !t.is_empty() && t.len() <= 200) else {
        return Ok(None);
    };
    let hash = sha256_hex(token);
    let Some(r) = first(
        db,
        "SELECT u.id, u.created_at, u.plus_since, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?1 AND s.expires_at > ?2",
        vals![hash.as_str(), now],
    )
    .await?
    else {
        return Ok(None);
    };
    let renew = r.int("expires_at") - now < SESSION_MS - DAY_MS;
    if renew {
        exec(db, "UPDATE sessions SET expires_at = ?2 WHERE token_hash = ?1", vals![hash, now + SESSION_MS]).await?;
    }
    Ok(Some((user_of(&r), renew)))
}

pub async fn delete_session(db: &impl Db, token: Option<&str>) -> Result<()> {
    if let Some(token) = token.filter(|t| !t.is_empty() && t.len() <= 200) {
        exec(db, "DELETE FROM sessions WHERE token_hash = ?1", vals![sha256_hex(token)]).await?;
    }
    Ok(())
}

/// Removes everything about a user. What was paid stays for the bookkeeping, tied to nobody.
pub async fn delete_user(db: &impl Db, user_id: &str) -> Result<()> {
    batch(
        db,
        vec![
            ("DELETE FROM sessions WHERE user_id = ?1", vals![user_id]),
            ("DELETE FROM runs WHERE user_id = ?1", vals![user_id]),
            ("DELETE FROM key_stats WHERE user_id = ?1", vals![user_id]),
            ("DELETE FROM packs WHERE user_id = ?1", vals![user_id]),
            ("DELETE FROM daily WHERE user_id = ?1", vals![user_id]),
            ("DELETE FROM tops WHERE player = ?1", vals![user_id]),
            ("DELETE FROM players WHERE id = ?1", vals![user_id]),
            ("UPDATE purchases SET user_id = NULL WHERE user_id = ?1", vals![user_id]),
            ("DELETE FROM users WHERE id = ?1", vals![user_id]),
        ],
    )
    .await
}

/// Has this Stripe event already changed something here?
pub async fn event_seen(db: &impl Db, id: &str) -> Result<bool> {
    Ok(first(db, "SELECT id FROM stripe_events WHERE id = ?1", vals![id]).await?.is_some())
}

fn remember_event(statements: &mut Vec<Stmt>, event_id: Option<&str>, now: i64) {
    if let Some(id) = event_id {
        statements.push(("DELETE FROM stripe_events WHERE at < ?1", vals![now - EVENT_MS]));
        statements.push(("INSERT OR IGNORE INTO stripe_events (id, at) VALUES (?1, ?2)", vals![id, now]));
    }
}

/// Records a paid Checkout Session and gives its user Plus. The same session again changes nothing, a session that
/// was paid back later gives nothing, and one whose user is gone is recorded without a user. The event, when there
/// is one, is remembered in the same transaction: either all of it happened or the event comes again.
pub async fn grant_plus(db: &impl Db, s: &Session, event_id: Option<&str>, now: i64) -> Result<()> {
    let user_id = s.user_id.as_deref();
    let mut statements: Vec<Stmt> = vec![
        (
            "INSERT INTO purchases (id, user_id, payment_intent, amount, currency, status, at) VALUES (?1, (SELECT id FROM users WHERE id = ?2), ?3, ?4, ?5, 'paid', ?6) ON CONFLICT (id) DO NOTHING",
            vals![s.id.as_str(), user_id, s.payment_intent.as_deref(), s.amount, s.currency.as_str(), now],
        ),
        (
            "UPDATE users SET plus_since = COALESCE(plus_since, ?3) WHERE id = ?2 AND EXISTS (SELECT 1 FROM purchases WHERE id = ?1 AND user_id = ?2 AND status = 'paid')",
            vals![s.id.as_str(), user_id, now],
        ),
    ];
    remember_event(&mut statements, event_id, now);
    batch(db, statements).await
}

/// Is there a purchase of ours with this payment intent?
pub async fn purchase_for_intent(db: &impl Db, payment_intent: &str) -> Result<bool> {
    Ok(first(db, "SELECT id FROM purchases WHERE payment_intent = ?1", vals![payment_intent]).await?.is_some())
}

/// A payment was paid back in full: the purchase is marked, and its user loses Plus unless another purchase of theirs
/// still stands. `user_id` is who the charge says it belongs to, for a refund that came before the purchase was recorded.
pub async fn revoke_plus(db: &impl Db, payment_intent: Option<&str>, user_id: Option<&str>, event_id: Option<&str>, now: i64) -> Result<()> {
    let mut statements: Vec<Stmt> = vec![
        ("UPDATE purchases SET status = 'refunded' WHERE payment_intent = ?1", vals![payment_intent]),
        (
            "UPDATE users SET plus_since = NULL WHERE (id = ?2 OR id IN (SELECT user_id FROM purchases WHERE payment_intent = ?1)) AND NOT EXISTS (SELECT 1 FROM purchases p WHERE p.user_id = users.id AND p.status = 'paid')",
            vals![payment_intent, user_id],
        ),
    ];
    remember_event(&mut statements, event_id, now);
    batch(db, statements).await
}
