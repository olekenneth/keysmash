//! Accounts and Keysmash Plus for keysmash.no: everything but the Cloudflare glue. The Worker answers on three
//! prefixes of the site's own host; the pages themselves are static.
//!
//!   GET    /auth/login?return=/path  to login.trygwe.no (OpenID Connect, authorization code with PKCE)
//!   GET    /auth/callback            back from there: a session cookie, and on to the page the visitor came from
//!   POST   /auth/logout              ends the session
//!   POST   /auth/hendelser           deletion events from the login provider (a signed Security Event Token)
//!   GET    /api/me                   who is logged in, and whether they have Plus
//!   DELETE /api/me                   deletes the account and everything stored for it
//!   POST   /api/plus/checkout        -> { url } of a Stripe Checkout page
//!   GET    /api/plus/confirm         ?session=cs_...: the Checkout the browser just came back from
//!   POST   /stripe/webhook           from Stripe (signed)
//!   POST   /api/runs, GET /api/runs, GET /api/stats        finished games and statistics (Plus)
//!   GET/POST /api/packs, GET/PUT/DELETE /api/packs/{id}    the user's own packs (Plus)
//!   GET    /api/daily                the day's challenge (everybody); POST stores a result (Plus)
//!   GET    /api/top?board=           a top list (everybody); POST a finished game for the lists (an account with a nickname)
//!   POST   /api/nick                 chooses the nickname the account is shown under on the lists, or takes it away
//!
//! The session is a random token in the cookie `ks_session` (HttpOnly); only its SHA-256 is stored.

pub mod data;
pub mod db;
pub mod http;
pub mod oidc;
pub mod store;
pub mod stripe;
pub mod top;
pub mod util;

use serde_json::{Value, json};

use crate::db::Db;
use crate::http::{Error, Http, Request, Response, Result, RsaVerify, empty, json as answer, read_json, redirect, set_cookie};
use crate::oidc::{LOGIN_TTL_MS, OidcConfig};
use crate::store::{SESSION_MS, User};
use crate::stripe::{PRODUCT, StripeEnv};
use crate::util::Random;

pub const SESSION_COOKIE: &str = "ks_session";
pub const LOGIN_COOKIE: &str = "ks_oidc";
/// What Plus costs, for the pages to show: 49 kr. The amount charged is the price at Stripe.
pub const PRICE_AMOUNT: i64 = 4900;
pub const PRICE_CURRENCY: &str = "nok";

const MAX_BODY: usize = 20_000;
/// A pack may be 20 000 characters, and a character may take several bytes and an escape in JSON.
const MAX_PACK_BODY: usize = 150_000;
const MAX_WEBHOOK_BODY: usize = 1_000_000;

/// The Worker's variables and secrets.
#[derive(Debug, Clone, Default)]
pub struct Config {
    pub issuer: String,
    pub client_id: String,
    pub client_secret: String,
    /// The site, and this Worker's own address: they share the host.
    pub public_url: String,
    /// The pages that may call with cookies.
    pub allowed_origins: Vec<String>,
    /// "on" or "preview": Plus can be bought. Anything else: it cannot (those who have it keep it).
    pub plus: String,
    pub session_secret: String,
    pub stripe_secret_key: String,
    pub stripe_webhook_secret: String,
    pub stripe_price_lookup: String,
}

/// One request's world: the configuration, the database, the way out, and the time.
pub struct App<'a, D, H, V, R> {
    pub cfg: &'a Config,
    pub db: &'a D,
    pub http: &'a H,
    pub rsa: &'a V,
    pub rng: &'a R,
    /// Epoch milliseconds.
    pub now: i64,
}

/// The path a login returns to: one of the site's own pages, given as a path that starts with a single slash.
pub fn return_path(wanted: Option<&str>) -> String {
    let Some(w) = wanted else {
        return "/".into();
    };
    let ok = w.len() <= 500
        && w.starts_with('/')
        && !w.starts_with("//")
        // A backslash is a slash to a browser, and a control character is dropped by it: "/\evil.example", "/\t/evil.example".
        && !w.chars().any(|c| c == '\\' || c.is_control())
        // Not back into the Worker's own paths.
        && !["/auth/", "/api/", "/stripe/"].iter().any(|p| w.starts_with(p));
    if ok { w.to_string() } else { "/".into() }
}

fn ok() -> Response {
    answer(200, &json!({ "ok": true }))
}

fn ignored(why: &str) -> Response {
    answer(200, &json!({ "ok": true, "ignored": why }))
}

fn checkout_session_id_ok(id: &str) -> bool {
    id.strip_prefix("cs_").is_some_and(|rest| (10..=200).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
}

impl<D: Db, H: Http, V: RsaVerify, R: Random> App<'_, D, H, V, R> {
    fn oidc(&self) -> OidcConfig<'_> {
        OidcConfig {
            issuer: &self.cfg.issuer,
            client_id: &self.cfg.client_id,
            client_secret: &self.cfg.client_secret,
            redirect_uri: format!("{}/auth/callback", self.cfg.public_url),
        }
    }

    fn plus_on(&self) -> bool {
        matches!(self.cfg.plus.as_str(), "on" | "preview")
    }

    fn stripe(&self) -> Result<StripeEnv<'_>> {
        if self.cfg.stripe_secret_key.is_empty() {
            return Err(Error::Http(503, "plus_off"));
        }
        Ok(StripeEnv { secret_key: &self.cfg.stripe_secret_key, price_lookup: &self.cfg.stripe_price_lookup })
    }

    fn session_cookie(&self, token: Option<&str>) -> String {
        set_cookie(SESSION_COOKIE, token.unwrap_or(""), if token.is_some() { SESSION_MS / 1000 } else { 0 }, "/")
    }

    fn login_cookie(&self, sealed: Option<&str>) -> String {
        set_cookie(LOGIN_COOKIE, sealed.unwrap_or(""), if sealed.is_some() { LOGIN_TTL_MS / 1000 } else { 0 }, "/auth")
    }

    async fn user(&self, req: &Request) -> Result<Option<User>> {
        Ok(store::user_for_session(self.db, req.cookie(SESSION_COOKIE), self.now).await?.map(|(user, _)| user))
    }

    async fn require_user(&self, req: &Request) -> Result<User> {
        self.user(req).await?.ok_or(Error::Http(401, "login_required"))
    }

    async fn require_plus(&self, req: &Request) -> Result<User> {
        let user = self.require_user(req).await?;
        if user.plus() { Ok(user) } else { Err(Error::Http(402, "plus_required")) }
    }

    async fn login(&self, req: &Request) -> Result<Response> {
        let (to, state) = oidc::start_login(&self.oidc(), self.rng, &return_path(req.param("return").as_deref()), self.now);
        Ok(redirect(&to, vec![self.login_cookie(Some(&oidc::seal_login(&state, &self.cfg.session_secret)))]))
    }

    async fn callback(&self, req: &Request) -> Result<Response> {
        let failed = || redirect(&format!("{}/?login=failed", self.cfg.public_url), vec![self.login_cookie(None)]);
        let Some(state) = oidc::open_login(req.cookie(LOGIN_COOKIE), &self.cfg.session_secret, self.now) else {
            return Ok(failed());
        };
        if req.param("state").as_deref() != Some(state.state.as_str()) {
            return Ok(failed());
        }
        // The provider says who answers (RFC 9207); an answer from anyone else is refused.
        if req.param("iss").is_some_and(|iss| iss != self.cfg.issuer) {
            return Ok(failed());
        }
        let Some(code) = req.param("code").filter(|c| !c.is_empty()) else {
            return Ok(failed());
        };
        let sub = match oidc::finish_login(&self.oidc(), &code, &state, self.now, self.http, self.rsa).await {
            Ok(sub) => sub,
            Err(e) => return Ok(Response { log: Some(format!("login failed: {e}")), ..failed() }),
        };
        let user = store::user_for_sub(self.db, self.rng, &sub, self.now).await?;
        let token = store::create_session(self.db, self.rng, &user.id, self.now).await?;
        Ok(redirect(&format!("{}{}", self.cfg.public_url, state.return_to), vec![self.login_cookie(None), self.session_cookie(Some(&token))]))
    }

    async fn me(&self, req: &Request) -> Result<Response> {
        let token = req.cookie(SESSION_COOKIE);
        let Some((user, renewed)) = store::user_for_session(self.db, token, self.now).await? else {
            let res = answer(200, &json!({ "user": null, "plus": self.cfg.plus }));
            // A cookie for a session that is gone is taken away.
            return Ok(if token.is_some() { res.with_header("set-cookie", self.session_cookie(None)) } else { res });
        };
        let res = answer(
            200,
            &json!({
                "user": { "id": user.id, "plus": user.plus(), "plusSince": user.plus_since, "createdAt": user.created_at, "nick": top::nick_of(self.db, &user.id).await? },
                "plus": self.cfg.plus,
                "price": { "amount": PRICE_AMOUNT, "currency": PRICE_CURRENCY },
            }),
        );
        // The session got ninety new days; so does its cookie.
        Ok(if renewed { res.with_header("set-cookie", self.session_cookie(token)) } else { res })
    }

    async fn delete_me(&self, req: &Request) -> Result<Response> {
        let user = self.require_user(req).await?;
        store::delete_user(self.db, &user.id).await?;
        Ok(ok().with_header("set-cookie", self.session_cookie(None)))
    }

    async fn logout(&self, req: &Request) -> Result<Response> {
        store::delete_session(self.db, req.cookie(SESSION_COOKIE)).await?;
        Ok(ok().with_header("set-cookie", self.session_cookie(None)))
    }

    /// The provider tells that an account is gone there: it goes here too, with everything stored for it.
    async fn provider_event(&self, req: &Request) -> Result<Response> {
        if req.body.len() > MAX_BODY {
            return Err(Error::Http(413, "too_large"));
        }
        let token = String::from_utf8_lossy(&req.body);
        let sub = match oidc::read_purge(&token, &self.oidc(), self.now, self.http, self.rsa).await {
            Ok(sub) => sub,
            Err(_) => return Ok(answer(400, &json!({ "err": "invalid_request" }))),
        };
        if let Some(sub) = sub
            && let Some(user_id) = store::user_id_for_sub(self.db, &sub).await?
        {
            store::delete_user(self.db, &user_id).await?;
        }
        Ok(empty(202))
    }

    async fn checkout(&self, req: &Request) -> Result<Response> {
        if !self.plus_on() {
            return Err(Error::Http(503, "plus_off"));
        }
        let user = self.require_user(req).await?;
        if user.plus() {
            return Err(Error::Http(409, "already_plus"));
        }
        let url = stripe::checkout(&self.stripe()?, self.http, &user.id, &self.cfg.public_url, self.now).await?;
        Ok(answer(200, &json!({ "url": url })))
    }

    /// Back from Checkout: ask Stripe about that session instead of waiting for the webhook.
    async fn confirm(&self, req: &Request) -> Result<Response> {
        let user = self.require_user(req).await?;
        let id = req.param("session").filter(|s| checkout_session_id_ok(s)).ok_or(Error::Http(400, "bad_session"))?;
        if user.plus() {
            return Ok(answer(200, &json!({ "plus": true })));
        }
        if let Some(s) = stripe::fetch_session(&self.stripe()?, self.http, &id).await?
            && s.ours
            && s.paid
            && !s.refunded
            && s.user_id.as_deref() == Some(user.id.as_str())
        {
            store::grant_plus(self.db, &s, None, self.now).await?;
        }
        let plus = store::get_user(self.db, &user.id).await?.is_some_and(|u| u.plus());
        Ok(answer(200, &json!({ "plus": plus })))
    }

    async fn webhook(&self, req: &Request) -> Result<Response> {
        if req.body.len() > MAX_WEBHOOK_BODY {
            return Err(Error::Http(413, "too_large"));
        }
        let Some(event) = stripe::read_event(&req.body, req.header("stripe-signature"), &self.cfg.stripe_webhook_secret, self.now) else {
            return Err(Error::Http(400, "bad_signature"));
        };
        match event.kind.as_str() {
            "checkout.session.completed" | "checkout.session.async_payment_succeeded" => {
                // The Stripe account has other products; their payments are not ours to record.
                let id = event.object.get("id").and_then(Value::as_str).unwrap_or("");
                if event.object.pointer("/metadata/product").and_then(Value::as_str) != Some(PRODUCT) || id.is_empty() {
                    return Ok(ignored("not ours"));
                }
                if store::event_seen(self.db, &event.id).await? {
                    return Ok(ignored("seen"));
                }
                // What is stored is what Stripe says now, not what the event carried.
                let Some(s) = stripe::fetch_session(&self.stripe()?, self.http, id).await? else {
                    return Ok(ignored("gone"));
                };
                if !s.ours || s.user_id.is_none() {
                    return Ok(ignored("not ours"));
                }
                if !s.paid || s.refunded {
                    // A payment that takes days: `async_payment_succeeded` comes when it is in.
                    return Ok(ignored("not paid"));
                }
                store::grant_plus(self.db, &s, Some(&event.id), self.now).await?;
                Ok(ok())
            }
            "charge.refunded" => {
                let refund = stripe::refund_of(&event.object);
                let known = match refund.payment_intent.as_deref() {
                    Some(pi) => store::purchase_for_intent(self.db, pi).await?,
                    None => false,
                };
                if !known && !refund.ours {
                    return Ok(ignored("not ours"));
                }
                if !refund.full {
                    return Ok(ignored("partial"));
                }
                if store::event_seen(self.db, &event.id).await? {
                    return Ok(ignored("seen"));
                }
                let user_id = if refund.ours { refund.user_id.as_deref() } else { None };
                store::revoke_plus(self.db, refund.payment_intent.as_deref(), user_id, Some(&event.id), self.now).await?;
                Ok(ok())
            }
            _ => Ok(ignored("type")),
        }
    }

    async fn runs(&self, req: &Request) -> Result<Response> {
        let user = self.require_plus(req).await?;
        if req.method == "POST" {
            let run = data::parse_run(&read_json(req, MAX_BODY)?, self.now)?;
            let id = data::add_run(self.db, self.rng, &user.id, &run, self.now).await?;
            return Ok(answer(200, &json!({ "id": id })));
        }
        let limit = req.param("limit").and_then(|l| l.parse::<i64>().ok()).unwrap_or(50);
        let before = req.param("before").and_then(|b| b.parse::<f64>().ok()).filter(|b| b.is_finite()).map(|b| b as i64);
        Ok(answer(200, &json!({ "runs": data::list_runs(self.db, &user.id, limit, before).await? })))
    }

    async fn stats(&self, req: &Request) -> Result<Response> {
        let user = self.require_plus(req).await?;
        let layout = req.param("layout").filter(|l| !l.is_empty());
        Ok(answer(200, &data::stats(self.db, &user.id, layout.as_deref()).await?))
    }

    async fn packs(&self, req: &Request) -> Result<Response> {
        let user = self.require_plus(req).await?;
        if req.method == "POST" {
            let pack = data::parse_pack(&read_json(req, MAX_PACK_BODY)?)?;
            let id = data::create_pack(self.db, self.rng, &user.id, &pack, self.now).await?;
            return Ok(answer(200, &json!({ "id": id })));
        }
        Ok(answer(200, &json!({ "packs": data::list_packs(self.db, &user.id).await? })))
    }

    async fn pack(&self, req: &Request, id: &str) -> Result<Response> {
        let user = self.require_plus(req).await?;
        match req.method.as_str() {
            "GET" => Ok(answer(200, &data::get_pack(self.db, &user.id, id).await?)),
            "PUT" => {
                let pack = data::parse_pack(&read_json(req, MAX_PACK_BODY)?)?;
                data::update_pack(self.db, &user.id, id, &pack, self.now).await?;
                Ok(answer(200, &json!({ "id": id })))
            }
            _ => {
                data::delete_pack(self.db, &user.id, id).await?;
                Ok(ok())
            }
        }
    }

    async fn daily(&self, req: &Request) -> Result<Response> {
        if req.method == "POST" {
            let user = self.require_plus(req).await?;
            return Ok(answer(200, &data::add_daily(self.db, &user.id, &read_json(req, MAX_BODY)?, self.now).await?));
        }
        let mut body = data::daily_public(self.now);
        if let Some(user) = self.user(req).await?.filter(User::plus)
            && let (Some(body), Value::Object(mine)) = (body.as_object_mut(), data::daily_state(self.db, &user.id, self.now).await?)
        {
            body.extend(mine);
        }
        Ok(answer(200, &body))
    }

    async fn top(&self, req: &Request) -> Result<Response> {
        if req.method == "POST" {
            let user = self.require_user(req).await?;
            let body = read_json(req, MAX_BODY)?;
            let run = data::parse_run(body.get("run").unwrap_or(&Value::Null), self.now)?;
            return Ok(answer(200, &top::submit(self.db, &user, &run, self.now).await?));
        }
        let board = req.param("board").and_then(|b| top::parse_board(&b)).ok_or(Error::Http(400, "bad_board"))?;
        let score = req.param("score").and_then(|s| s.parse::<i64>().ok()).filter(|s| (0..=1_000_000_000).contains(s));
        Ok(answer(200, &top::list(self.db, &board, req.param("nick").as_deref(), score).await?))
    }

    async fn nick(&self, req: &Request) -> Result<Response> {
        let user = self.require_user(req).await?;
        Ok(answer(200, &top::set_nick(self.db, &user, &read_json(req, MAX_BODY)?, self.now).await?))
    }

    fn origin_allowed(&self, req: &Request) -> bool {
        req.header("origin").is_some_and(|o| self.cfg.allowed_origins.iter().any(|a| a == o))
    }

    async fn route(&self, req: &Request) -> Result<Response> {
        let path = req.path.as_str();
        let m = req.method.as_str();
        let method = Error::Http(405, "method_not_allowed");

        // Called by servers, each with its own proof; no cookies and no check of where the call comes from.
        if path == "/stripe/webhook" {
            return if m == "POST" { self.webhook(req).await } else { Err(method) };
        }
        if path == "/auth/hendelser" {
            return if m == "POST" { self.provider_event(req).await } else { Err(method) };
        }

        // Navigations by the browser.
        if path == "/auth/login" || path == "/auth/callback" {
            // The login state is sealed with this secret; without one anybody could make their own.
            if self.cfg.session_secret.is_empty() || self.cfg.client_secret.is_empty() {
                return Err(Error::Internal("SESSION_SECRET or OIDC_CLIENT_SECRET is not set".into()));
            }
            return match (m, path) {
                ("GET", "/auth/login") => self.login(req).await,
                ("GET", _) => self.callback(req).await,
                _ => Err(method),
            };
        }

        // Called by the pages' script, with the session cookie.
        let pack_id = path.strip_prefix("/api/packs/").filter(|id| data::pack_id_ok(id));
        let allowed: &[&str] = match path {
            "/auth/logout" | "/api/plus/checkout" | "/api/nick" => &["POST"],
            "/api/me" => &["GET", "DELETE"],
            "/api/plus/confirm" | "/api/stats" => &["GET"],
            "/api/runs" | "/api/packs" | "/api/daily" | "/api/top" => &["GET", "POST"],
            _ if pack_id.is_some() => &["GET", "PUT", "DELETE"],
            _ => return Err(Error::Http(404, "not_found")),
        };
        if m == "OPTIONS" {
            if !self.origin_allowed(req) {
                return Ok(empty(403));
            }
            return Ok(empty(204)
                .with_header("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS")
                .with_header("access-control-allow-headers", "content-type")
                .with_header("access-control-max-age", "86400"));
        }
        // Anything that changes something must come from one of our pages (the cookie alone is not enough).
        if m != "GET" && !self.origin_allowed(req) {
            return Err(Error::Http(403, "bad_origin"));
        }
        if !allowed.contains(&m) {
            return Err(method);
        }
        match (m, path) {
            ("POST", "/auth/logout") => self.logout(req).await,
            ("GET", "/api/me") => self.me(req).await,
            ("DELETE", "/api/me") => self.delete_me(req).await,
            (_, "/api/plus/checkout") => self.checkout(req).await,
            (_, "/api/plus/confirm") => self.confirm(req).await,
            (_, "/api/runs") => self.runs(req).await,
            (_, "/api/stats") => self.stats(req).await,
            (_, "/api/packs") => self.packs(req).await,
            (_, "/api/daily") => self.daily(req).await,
            (_, "/api/top") => self.top(req).await,
            (_, "/api/nick") => self.nick(req).await,
            _ => self.pack(req, pack_id.unwrap_or_default()).await,
        }
    }

    /// Answers a request. Never an error: what went wrong is in the answer, and in its `log` when it was ours.
    pub async fn handle(&self, req: &Request) -> Response {
        let mut res = match self.route(req).await {
            Ok(res) => res,
            Err(e) => e.response(),
        };
        // The pages are on this host, so this matters only for another origin in ALLOWED_ORIGINS (a local page, say).
        if self.origin_allowed(req) {
            res.headers.push(("access-control-allow-origin".into(), req.header("origin").unwrap_or_default().to_string()));
            res.headers.push(("access-control-allow-credentials".into(), "true".into()));
            res.headers.push(("vary".into(), "Origin".into()));
        }
        res
    }
}
