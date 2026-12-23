//! The world the tests run in: SQLite (in memory, with the real migration) as the database, a login provider and a
//! Stripe that answer from tables, and RSA done by the `rsa` crate. Every SQL statement of the crate is run for real.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::future::Future;
use std::sync::OnceLock;
use std::task::{Context, Poll, Waker};

use keysmash_core::db::{Db, Row, Stmt, Val};
use keysmash_core::http::{Http, Incoming, Outgoing, Request, Response, RsaVerify};
use keysmash_core::util::{Random, b64, b64url, hmac_hex, pairs, sha256, unb64url};
use keysmash_core::{App, Config, oidc};
use rand::RngCore;
use rsa::pkcs1v15::{Signature, SigningKey, VerifyingKey};
use rsa::sha2::Sha256;
use rsa::signature::{SignatureEncoding, Signer, Verifier};
use rsa::traits::PublicKeyParts;
use rsa::{BigUint, RsaPrivateKey, RsaPublicKey};
use serde_json::{Map, Value, json};

/// 2026-12-15T12:00:00Z
pub const NOW: i64 = 1_797_336_000_000;
pub const MIN: i64 = 60_000;
pub const DAY: i64 = 24 * 60 * MIN;
pub const SITE: &str = "https://keysmash.no";
pub const ISSUER: &str = "https://login.example";
pub const WHSEC: &str = "whsec_test";
const MIGRATIONS: [&str; 2] = [include_str!("../../../../migrations/0001_init.sql"), include_str!("../../../../migrations/0002_top.sql")];

/// Nothing in the tests waits for anything, so a future is done when it is polled until it is.
pub fn block_on<F: Future>(f: F) -> F::Output {
    let mut f = std::pin::pin!(f);
    let mut cx = Context::from_waker(Waker::noop());
    loop {
        if let Poll::Ready(v) = f.as_mut().poll(&mut cx) {
            return v;
        }
    }
}

pub struct Sqlite(pub rusqlite::Connection);

fn bind(params: &[Val]) -> Vec<rusqlite::types::Value> {
    use rusqlite::types::Value as V;
    params
        .iter()
        .map(|v| match v {
            Val::Null => V::Null,
            Val::Int(i) => V::Integer(*i),
            Val::Real(f) => V::Real(*f),
            Val::Text(s) => V::Text(s.clone()),
        })
        .collect()
}

impl Sqlite {
    fn new() -> Sqlite {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        for m in MIGRATIONS {
            c.execute_batch(m).unwrap();
        }
        Sqlite(c)
    }

    fn select(&self, sql: &str, params: &[Val]) -> Result<Vec<Row>, String> {
        use rusqlite::types::ValueRef;
        let e = |e: rusqlite::Error| format!("{e} in: {sql}");
        let mut stmt = self.0.prepare(sql).map_err(e)?;
        let names: Vec<String> = stmt.column_names().iter().map(|n| n.to_string()).collect();
        let mut rows = stmt.query(rusqlite::params_from_iter(bind(params))).map_err(e)?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().map_err(e)? {
            let mut m = Map::new();
            for (i, name) in names.iter().enumerate() {
                let v = match r.get_ref(i).map_err(e)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => json!(n),
                    // As D1 does it: a number is a JavaScript number, and a whole one reads as an integer.
                    ValueRef::Real(f) if f.fract() == 0.0 && f.abs() < 9e15 => json!(f as i64),
                    ValueRef::Real(f) => json!(f),
                    ValueRef::Text(t) => json!(String::from_utf8_lossy(t)),
                    ValueRef::Blob(_) => Value::Null,
                };
                m.insert(name.clone(), v);
            }
            out.push(Row(m));
        }
        Ok(out)
    }

    fn run(&self, sql: &str, params: &[Val]) -> Result<u64, String> {
        self.0.execute(sql, rusqlite::params_from_iter(bind(params))).map(|n| n as u64).map_err(|e| format!("{e} in: {sql}"))
    }

    /// Rows for a test to look at.
    pub fn rows(&self, sql: &str) -> Vec<Row> {
        self.select(sql, &[]).unwrap()
    }

    pub fn count(&self, table: &str) -> usize {
        self.rows(&format!("SELECT 1 AS x FROM {table}")).len()
    }
}

impl Db for Sqlite {
    async fn query(&self, sql: &str, params: Vec<Val>) -> Result<Vec<Row>, String> {
        self.select(sql, &params)
    }

    async fn exec(&self, sql: &str, params: Vec<Val>) -> Result<u64, String> {
        self.run(sql, &params)
    }

    async fn batch(&self, statements: Vec<Stmt>) -> Result<(), String> {
        self.0.execute_batch("BEGIN").map_err(|e| e.to_string())?;
        for (sql, params) in &statements {
            if let Err(e) = self.run(sql, params) {
                self.0.execute_batch("ROLLBACK").map_err(|e| e.to_string())?;
                return Err(e);
            }
        }
        self.0.execute_batch("COMMIT").map_err(|e| e.to_string())
    }
}

/// Two keys for the whole test run: the provider's, and somebody else's.
fn keys() -> &'static (RsaPrivateKey, RsaPrivateKey) {
    static KEYS: OnceLock<(RsaPrivateKey, RsaPrivateKey)> = OnceLock::new();
    KEYS.get_or_init(|| {
        let mut rng = rand::thread_rng();
        (RsaPrivateKey::new(&mut rng, 2048).unwrap(), RsaPrivateKey::new(&mut rng, 2048).unwrap())
    })
}

fn sign_with(key: &RsaPrivateKey, header: &Value, claims: &Value) -> String {
    let head = format!("{}.{}", b64url(header.to_string().as_bytes()), b64url(claims.to_string().as_bytes()));
    let signature = SigningKey::<Sha256>::new(key.clone()).sign(head.as_bytes());
    format!("{head}.{}", b64url(&signature.to_bytes()))
}

/// A token signed by the provider's key.
pub fn sign(claims: &Value) -> String {
    sign_with(&keys().0, &json!({ "alg": "RS256", "kid": "k1" }), claims)
}

/// A token signed by a key the provider does not have.
pub fn sign_other(claims: &Value) -> String {
    sign_with(&keys().1, &json!({ "alg": "RS256", "kid": "k1" }), claims)
}

/// A token whose header is not what we take, over the provider's own signature.
pub fn sign_header(header: &Value, claims: &Value) -> String {
    sign_with(&keys().0, header, claims)
}

pub struct TestRsa;

impl RsaVerify for TestRsa {
    async fn verify_rs256(&self, n: &str, e: &str, message: &[u8], signature: &[u8]) -> bool {
        let number = |s: &str| BigUint::from_bytes_be(&unb64url(s).unwrap());
        let key = RsaPublicKey::new(number(n), number(e)).unwrap();
        Signature::try_from(signature).is_ok_and(|s| VerifyingKey::<Sha256>::new(key).verify(message, &s).is_ok())
    }
}

pub struct TestRng;

impl Random for TestRng {
    fn fill(&self, buf: &mut [u8]) {
        rand::thread_rng().fill_bytes(buf);
    }
}

/// What the provider and Stripe answer; tests change these.
pub struct Net {
    pub sub: RefCell<String>,
    pub nonce: RefCell<Option<String>>,
    /// The code_challenge of the login that is under way; the token endpoint checks the verifier against it.
    pub challenge: RefCell<Option<String>>,
    /// An ID token to answer with instead of a good one.
    pub token: RefCell<Option<String>>,
    /// The kid the provider publishes its key under.
    pub kid: RefCell<String>,
    pub jwks_fetches: Cell<usize>,
    pub sessions: RefCell<HashMap<String, Value>>,
    pub stripe_down: Cell<bool>,
    pub calls: RefCell<Vec<Outgoing>>,
}

/// A call to Stripe: the method, the path under /v1, and the fields of its query or form.
pub type StripeCall = (String, String, Vec<(String, String)>);

fn reply(status: u16, body: Value) -> Result<Incoming, String> {
    Ok(Incoming { status, body: body.to_string() })
}

impl Net {
    fn new() -> Net {
        Net {
            sub: RefCell::new("sub-1".into()),
            nonce: RefCell::new(None),
            challenge: RefCell::new(None),
            token: RefCell::new(None),
            kid: RefCell::new("k1".into()),
            jwks_fetches: Cell::new(0),
            sessions: RefCell::new(HashMap::new()),
            stripe_down: Cell::new(false),
            calls: RefCell::new(Vec::new()),
        }
    }

    /// The calls made to Stripe so far.
    pub fn stripe_calls(&self) -> Vec<StripeCall> {
        self.calls
            .borrow()
            .iter()
            .filter_map(|c| {
                let rest = c.url.strip_prefix("https://api.stripe.com/v1")?;
                let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
                Some((c.method.to_string(), path.to_string(), pairs(c.body.as_deref().unwrap_or(query))))
            })
            .collect()
    }
}

fn header<'a>(request: &'a Outgoing, name: &str) -> Option<&'a str> {
    request.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

impl Http for Net {
    async fn send(&self, request: Outgoing) -> Result<Incoming, String> {
        self.calls.borrow_mut().push(request.clone());
        if request.url == format!("{ISSUER}/jwks") {
            self.jwks_fetches.set(self.jwks_fetches.get() + 1);
            let public = keys().0.to_public_key();
            return reply(
                200,
                json!({ "keys": [{ "kty": "RSA", "kid": *self.kid.borrow(), "alg": "RS256", "use": "sig", "n": b64url(&public.n().to_bytes_be()), "e": b64url(&public.e().to_bytes_be()) }] }),
            );
        }
        if request.url == format!("{ISSUER}/token") {
            assert_eq!(request.method, "POST");
            assert_eq!(header(&request, "authorization"), Some(format!("Basic {}", b64(b"keysmash:s3cret")).as_str()));
            let fields: HashMap<String, String> = pairs(request.body.as_deref().unwrap()).into_iter().collect();
            assert_eq!(fields["grant_type"], "authorization_code");
            assert_eq!(fields["redirect_uri"], format!("{SITE}/auth/callback"));
            assert_eq!(Some(b64url(&sha256(fields["code_verifier"].as_bytes()))), *self.challenge.borrow(), "PKCE: the verifier must match the challenge");
            let token = self.token.borrow().clone().unwrap_or_else(|| {
                sign(&json!({ "iss": ISSUER, "aud": "keysmash", "sub": *self.sub.borrow(), "exp": NOW / 1000 + 1000 * 86400, "iat": NOW / 1000, "nonce": *self.nonce.borrow(), "trygwe_assurance": 1 }))
            });
            return reply(200, json!({ "id_token": token }));
        }
        if let Some(rest) = request.url.strip_prefix("https://api.stripe.com/v1") {
            assert_eq!(header(&request, "authorization"), Some("Bearer sk_test_x"));
            if self.stripe_down.get() {
                return reply(500, json!({ "error": { "message": "down" } }));
            }
            let path = rest.split('?').next().unwrap();
            if path == "/prices" {
                return reply(200, json!({ "data": [{ "id": "price_1", "active": true, "metadata": { "tax_rate": "txr_1" } }] }));
            }
            if path == "/checkout/sessions" && request.method == "POST" {
                return reply(200, json!({ "id": "cs_test_new", "url": "https://checkout.stripe.com/c/pay/x" }));
            }
            if let Some(id) = path.strip_prefix("/checkout/sessions/") {
                return match self.sessions.borrow().get(id) {
                    Some(s) => reply(200, s.clone()),
                    None => reply(404, json!({ "error": { "code": "resource_missing" } })),
                };
            }
        }
        panic!("unexpected call to {}", request.url);
    }
}

/// An answer, with what the tests ask of it.
pub struct Res(pub Response);

impl Res {
    pub fn status(&self) -> u16 {
        self.0.status
    }

    pub fn json(&self) -> Value {
        serde_json::from_str(&self.0.body).unwrap_or_else(|_| panic!("not JSON: {:?}", self.0.body))
    }

    pub fn error(&self) -> (u16, String) {
        (self.0.status, self.json()["error"].as_str().unwrap_or("").to_string())
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.0.header(name)
    }

    pub fn set_cookies(&self) -> Vec<&str> {
        self.0.headers.iter().filter(|(k, _)| k == "set-cookie").map(|(_, v)| v.as_str()).collect()
    }

    /// The value a cookie is set to in this answer.
    pub fn cookie(&self, name: &str) -> Option<String> {
        self.set_cookies().iter().find_map(|c| c.split(';').next()?.strip_prefix(&format!("{name}=")).map(str::to_string))
    }
}

/// How a request differs from the usual one: from the site, now, without a body.
#[derive(Default, Clone)]
pub struct Opt {
    pub body: Option<Value>,
    pub raw: Option<Vec<u8>>,
    pub cookie: Option<String>,
    /// Another origin than the site's.
    pub origin: Option<&'static str>,
    pub no_origin: bool,
    pub headers: Vec<(&'static str, String)>,
    pub at: Option<i64>,
}

pub struct World {
    pub cfg: Config,
    pub db: Sqlite,
    pub net: Net,
}

impl World {
    pub fn new() -> World {
        oidc::forget_keys();
        World {
            cfg: Config {
                issuer: ISSUER.into(),
                client_id: "keysmash".into(),
                client_secret: "s3cret".into(),
                public_url: SITE.into(),
                allowed_origins: vec![SITE.into()],
                plus: "on".into(),
                session_secret: "session-secret".into(),
                stripe_secret_key: "sk_test_x".into(),
                stripe_webhook_secret: WHSEC.into(),
                stripe_price_lookup: "keysmash_plus_lifetime".into(),
            },
            db: Sqlite::new(),
            net: Net::new(),
        }
    }

    pub fn call(&self, method: &str, target: &str, o: Opt) -> Res {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let mut headers: Vec<(String, String)> = o.headers.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
        if let Some(c) = &o.cookie {
            headers.push(("cookie".into(), c.clone()));
        }
        if !o.no_origin {
            headers.push(("origin".into(), o.origin.unwrap_or(SITE).to_string()));
        }
        if o.body.is_some() {
            headers.push(("content-type".into(), "application/json".into()));
        }
        let body = o.raw.clone().or_else(|| o.body.as_ref().map(|b| b.to_string().into_bytes())).unwrap_or_default();
        let request = Request { method: method.into(), path: path.into(), query: query.into(), headers, body };
        let app = App { cfg: &self.cfg, db: &self.db, http: &self.net, rsa: &TestRsa, rng: &TestRng, now: o.at.unwrap_or(NOW) };
        Res(block_on(app.handle(&request)))
    }

    pub fn get(&self, target: &str, cookie: &str) -> Res {
        self.call("GET", target, Opt { cookie: Some(cookie.into()), ..Opt::default() })
    }

    /// A request with a JSON body from a logged-in page.
    pub fn send(&self, method: &str, target: &str, cookie: &str, body: Value) -> Res {
        self.call(method, target, Opt { cookie: Some(cookie.into()), body: Some(body), ..Opt::default() })
    }

    pub fn send_at(&self, method: &str, target: &str, cookie: &str, body: Value, at: i64) -> Res {
        self.call(method, target, Opt { cookie: Some(cookie.into()), body: Some(body), at: Some(at), ..Opt::default() })
    }

    /// The first half of a login: the answer of /auth/login, and the query of the address it sends the browser to.
    pub fn start_login(&self, target: &str, at: i64) -> (Res, HashMap<String, String>) {
        let start = self.call("GET", target, Opt { no_origin: true, at: Some(at), ..Opt::default() });
        assert_eq!(start.status(), 302);
        let to = start.header("location").unwrap().to_string();
        let query: HashMap<String, String> = pairs(to.split_once('?').unwrap().1).into_iter().collect();
        *self.net.nonce.borrow_mut() = Some(query["nonce"].clone());
        *self.net.challenge.borrow_mut() = Some(query["code_challenge"].clone());
        (start, query)
    }

    pub fn callback(&self, query: &str, cookie: &str, at: i64) -> Res {
        self.call("GET", &format!("/auth/callback?{query}"), Opt { no_origin: true, cookie: Some(cookie.into()), at: Some(at), ..Opt::default() })
    }

    /// A whole login; returns the session cookie as a Cookie header.
    pub fn login_at(&self, sub: &str, at: i64) -> String {
        *self.net.sub.borrow_mut() = sub.to_string();
        let (start, query) = self.start_login("/auth/login?return=%2Fstats%3Ftab%3Dkeys", at);
        let back = self.callback(
            &format!("code=abc&state={}&iss={}", query["state"], keysmash_core::util::enc(ISSUER)),
            &format!("ks_oidc={}", start.cookie("ks_oidc").unwrap()),
            at,
        );
        assert_eq!(back.status(), 302);
        assert_eq!(back.header("location"), Some(format!("{SITE}/stats?tab=keys").as_str()));
        format!("ks_session={}", back.cookie("ks_session").unwrap())
    }

    pub fn login(&self, sub: &str) -> String {
        self.login_at(sub, NOW)
    }

    /// The id of the user with this subject.
    pub fn user_id(&self, sub: &str) -> String {
        self.db.rows(&format!("SELECT id FROM users WHERE sub = '{sub}'"))[0].text("id")
    }

    pub fn has_plus(&self, cookie: &str) -> bool {
        self.get("/api/me", cookie).json()["user"]["plus"].as_bool().unwrap()
    }

    /// Gives a user Plus without Stripe, for the tests of what Plus unlocks.
    pub fn give_plus(&self, sub: &str) {
        self.db.0.execute("UPDATE users SET plus_since = ?1 WHERE sub = ?2", rusqlite::params![NOW, sub]).unwrap();
    }

    /// A logged-in user with Plus.
    pub fn plus_user(&self, sub: &str) -> String {
        let cookie = self.login(sub);
        self.give_plus(sub);
        cookie
    }

    /// An event signed with `secret` at `signed_at`, arriving at `at`.
    fn deliver(&self, event: &Value, secret: &str, signed_at: i64, at: i64) -> Res {
        let raw = event.to_string();
        let t = signed_at / 1000;
        let v1 = hmac_hex(secret, format!("{t}.{raw}").as_bytes());
        self.call(
            "POST",
            "/stripe/webhook",
            Opt {
                raw: Some(raw.into_bytes()),
                no_origin: true,
                at: Some(at),
                headers: vec![("stripe-signature", format!("t={t},v1={v1}")), ("content-type", "application/json".into())],
                ..Opt::default()
            },
        )
    }

    /// An event arriving now, signed with `secret` at `signed_at`.
    pub fn webhook_with(&self, event: &Value, secret: &str, signed_at: i64) -> Res {
        self.deliver(event, secret, signed_at, NOW)
    }

    /// An event from Stripe, signed and arriving at `at`.
    pub fn webhook_at(&self, event: &Value, at: i64) -> Res {
        self.deliver(event, WHSEC, at, at)
    }

    pub fn webhook(&self, event: &Value) -> Res {
        self.webhook_at(event, NOW)
    }

    /// A Checkout Session at Stripe: finished and paid by this user, unless `extra` says otherwise.
    pub fn stripe_session(&self, id: &str, user_id: &str, extra: Value) {
        let mut s = json!({
            "id": id, "mode": "payment", "status": "complete", "payment_status": "paid", "client_reference_id": user_id, "amount_total": 4900, "currency": "nok",
            "metadata": { "user_id": user_id, "product": "keysmash-plus" },
            "payment_intent": { "id": format!("pi_{id}"), "latest_charge": { "id": format!("ch_{id}"), "refunded": false } },
        });
        s.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap_or_default());
        self.net.sessions.borrow_mut().insert(id.to_string(), s);
    }
}

/// The event Stripe sends when a Checkout Session is finished.
pub fn completed(event_id: &str, session_id: &str) -> Value {
    json!({ "id": event_id, "type": "checkout.session.completed", "data": { "object": { "id": session_id, "metadata": { "product": "keysmash-plus" } } } })
}

/// The event Stripe sends when a charge is paid back.
pub fn refunded(event_id: &str, session_id: &str, user_id: &str, full: bool) -> Value {
    json!({ "id": event_id, "type": "charge.refunded", "data": { "object": {
        "id": format!("ch_{session_id}"), "refunded": full, "payment_intent": format!("pi_{session_id}"), "metadata": { "user_id": user_id, "product": "keysmash-plus" },
    } } })
}
