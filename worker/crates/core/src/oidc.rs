//! The login: OpenID Connect against login.trygwe.no, authorization code with PKCE. This Worker is the client; the
//! browser never sees a token. Trygwe gives a random subject and nothing we keep besides: no name, no e-mail address.
//!
//! One issuer, one algorithm (RS256), one flow. The signature itself is checked by the platform (`RsaVerify`);
//! everything around it is checked here.

use std::cell::RefCell;

use serde_json::{Value, json};

use crate::http::{Http, Outgoing, RsaVerify};
use crate::util::{Random, b64, b64url, enc, form, hmac_hex, random_token, same_secret, sha256, unb64url};

pub struct OidcConfig<'a> {
    pub issuer: &'a str,
    pub client_id: &'a str,
    pub client_secret: &'a str,
    /// Where Trygwe sends the browser back, exactly as registered there.
    pub redirect_uri: String,
}

/// What is kept in the browser (signed) between /auth/login and /auth/callback. Ten minutes.
#[derive(Debug, Clone, PartialEq)]
pub struct LoginState {
    pub state: String,
    pub nonce: String,
    pub verifier: String,
    pub return_to: String,
    pub exp: i64,
}

pub const LOGIN_TTL_MS: i64 = 10 * 60_000;

/// The address at the provider to send the browser to, and what to remember until it comes back.
pub fn start_login(cfg: &OidcConfig, rng: &impl Random, return_to: &str, now: i64) -> (String, LoginState) {
    let login = LoginState {
        state: random_token(rng, 16),
        nonce: random_token(rng, 16),
        verifier: random_token(rng, 32),
        return_to: return_to.to_string(),
        exp: now + LOGIN_TTL_MS,
    };
    let challenge = b64url(&sha256(login.verifier.as_bytes()));
    let query = form(&[
        ("client_id", cfg.client_id),
        ("redirect_uri", &cfg.redirect_uri),
        ("response_type", "code"),
        ("scope", "openid"),
        ("state", &login.state),
        ("nonce", &login.nonce),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    (format!("{}/authorize?{query}", cfg.issuer), login)
}

pub fn seal_login(login: &LoginState, secret: &str) -> String {
    let body = b64url(
        json!({ "state": login.state, "nonce": login.nonce, "verifier": login.verifier, "returnTo": login.return_to, "exp": login.exp }).to_string().as_bytes(),
    );
    let mac = hmac_hex(secret, body.as_bytes());
    format!("{body}.{mac}")
}

pub fn open_login(sealed: Option<&str>, secret: &str, now: i64) -> Option<LoginState> {
    let (body, mac) = sealed?.split_once('.')?;
    if body.is_empty() || !same_secret(mac, &hmac_hex(secret, body.as_bytes())) {
        return None;
    }
    let v: Value = serde_json::from_slice(&unb64url(body)?).ok()?;
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let login =
        LoginState { state: text("state")?, nonce: text("nonce")?, verifier: text("verifier")?, return_to: text("returnTo")?, exp: v.get("exp")?.as_i64()? };
    (login.exp > now).then_some(login)
}

// The keys of the issuer, kept in the isolate for ten minutes and fetched again when a token names a key that is not there.
struct Jwks {
    issuer: String,
    at: i64,
    keys: Vec<Value>,
}

thread_local! {
    static JWKS: RefCell<Option<Jwks>> = const { RefCell::new(None) };
}
const JWKS_TTL_MS: i64 = 10 * 60_000;

pub fn forget_keys() {
    JWKS.with(|c| *c.borrow_mut() = None);
}

async fn keys(issuer: &str, now: i64, http: &impl Http, force: bool) -> Result<Vec<Value>, String> {
    if !force && let Some(cached) = JWKS.with(|c| c.borrow().as_ref().filter(|j| j.issuer == issuer && now - j.at < JWKS_TTL_MS).map(|j| j.keys.clone())) {
        return Ok(cached);
    }
    let res =
        http.send(Outgoing { method: "GET", url: format!("{issuer}/jwks"), headers: vec![("accept".into(), "application/json".into())], body: None }).await?;
    if !(200..300).contains(&res.status) {
        return Err(format!("jwks {}", res.status));
    }
    let body: Value = serde_json::from_str(&res.body).map_err(|_| "jwks is not JSON".to_string())?;
    let keys = body.get("keys").and_then(Value::as_array).cloned().unwrap_or_default();
    JWKS.with(|c| *c.borrow_mut() = Some(Jwks { issuer: issuer.to_string(), at: now, keys: keys.clone() }));
    Ok(keys)
}

/// The smallest RSA key we take a signature from, in bytes of its modulus (2048 bits).
const MIN_MODULUS: usize = 256;

/// Verifies an RS256 JWS from the issuer and returns its claims. An error for anything else.
pub async fn verify_jws(token: &str, issuer: &str, now: i64, http: &impl Http, rsa: &impl RsaVerify) -> Result<Value, String> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 {
        return Err("not a JWS".into());
    }
    let part = |i: usize| -> Result<Value, String> {
        unb64url(parts[i]).and_then(|b| serde_json::from_slice::<Value>(&b).ok()).ok_or_else(|| "not a JWS".to_string())
    };
    let header = part(0)?;
    if header.get("alg").and_then(Value::as_str) != Some("RS256") {
        return Err("unexpected alg".into());
    }
    let kid = header.get("kid").and_then(Value::as_str);
    let find = |list: &[Value]| -> Option<Value> {
        list.iter()
            .find(|k| k.get("kty").and_then(Value::as_str) == Some("RSA") && kid.is_none_or(|id| k.get("kid").and_then(Value::as_str) == Some(id)))
            .cloned()
    };
    let mut jwk = find(&keys(issuer, now, http, false).await?);
    if jwk.is_none() {
        jwk = find(&keys(issuer, now, http, true).await?);
    }
    let jwk = jwk.ok_or("unknown key")?;
    let (n, e) = (jwk.get("n").and_then(Value::as_str).ok_or("bad key")?, jwk.get("e").and_then(Value::as_str).ok_or("bad key")?);
    if unb64url(n).is_none_or(|m| m.len() < MIN_MODULUS) {
        return Err("weak key".into());
    }
    let signature = unb64url(parts[2]).ok_or("not a JWS")?;
    if !rsa.verify_rs256(n, e, format!("{}.{}", parts[0], parts[1]).as_bytes(), &signature).await {
        return Err("bad signature".into());
    }
    let claims = part(1)?;
    if claims.get("iss").and_then(Value::as_str) != Some(issuer) {
        return Err("wrong issuer".into());
    }
    Ok(claims)
}

fn audience_is(aud: Option<&Value>, client_id: &str) -> bool {
    match aud {
        Some(Value::String(s)) => s == client_id,
        Some(Value::Array(a)) => a.len() == 1 && a[0].as_str() == Some(client_id),
        _ => false,
    }
}

const SKEW_S: f64 = 60.0;

/// Exchanges the code and validates the ID token (signature, iss, aud, exp, nonce). Returns the subject.
pub async fn finish_login(cfg: &OidcConfig<'_>, code: &str, login: &LoginState, now: i64, http: &impl Http, rsa: &impl RsaVerify) -> Result<String, String> {
    let basic = b64(format!("{}:{}", enc(cfg.client_id), enc(cfg.client_secret)).as_bytes());
    let res = http
        .send(Outgoing {
            method: "POST",
            url: format!("{}/token", cfg.issuer),
            headers: vec![
                ("content-type".into(), "application/x-www-form-urlencoded".into()),
                ("accept".into(), "application/json".into()),
                ("authorization".into(), format!("Basic {basic}")),
            ],
            body: Some(form(&[("grant_type", "authorization_code"), ("code", code), ("redirect_uri", &cfg.redirect_uri), ("code_verifier", &login.verifier)])),
        })
        .await?;
    if !(200..300).contains(&res.status) {
        return Err(format!("token {}", res.status));
    }
    let body: Value = serde_json::from_str(&res.body).map_err(|_| "token answer is not JSON".to_string())?;
    let id_token = body.get("id_token").and_then(Value::as_str).ok_or("no id_token")?;
    let c = verify_jws(id_token, cfg.issuer, now, http, rsa).await?;
    if !audience_is(c.get("aud"), cfg.client_id) {
        return Err("wrong audience".into());
    }
    if c.get("exp").and_then(Value::as_f64).is_none_or(|exp| exp + SKEW_S < now as f64 / 1000.0) {
        return Err("expired".into());
    }
    if c.get("nonce").and_then(Value::as_str) != Some(login.nonce.as_str()) {
        return Err("wrong nonce".into());
    }
    match c.get("sub").and_then(Value::as_str) {
        Some(sub) if !sub.is_empty() && sub.len() <= 200 => Ok(sub.to_string()),
        _ => Err("no subject".into()),
    }
}

pub const PURGED: &str = "https://schemas.openid.net/secevent/risc/event-type/account-purged";

/// A deletion event from the provider (a Security Event Token, RFC 8417): the subject whose account is gone.
/// `Ok(None)` for a valid token about something else.
pub async fn read_purge(token: &str, cfg: &OidcConfig<'_>, now: i64, http: &impl Http, rsa: &impl RsaVerify) -> Result<Option<String>, String> {
    let c = verify_jws(token.trim(), cfg.issuer, now, http, rsa).await?;
    if !audience_is(c.get("aud"), cfg.client_id) {
        return Err("wrong audience".into());
    }
    let Some(event) = c.get("events").and_then(|e| e.get(PURGED)) else {
        return Ok(None);
    };
    let subject = event.get("subject").ok_or("bad subject")?;
    let field = |k: &str| subject.get(k).and_then(Value::as_str);
    match (field("format"), field("iss"), field("sub")) {
        (Some("iss_sub"), Some(iss), Some(sub)) if iss == cfg.issuer => Ok(Some(sub.to_string())),
        _ => Err("bad subject".into()),
    }
}
