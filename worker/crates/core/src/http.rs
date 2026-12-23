//! The request that came in, the answer that goes out, and the calls this Worker makes itself. Plain data, so the
//! routes can be run and tested without Cloudflare.

use serde_json::{Value, json};

use crate::util::pairs;

/// A request to this Worker.
#[derive(Debug, Clone, Default)]
pub struct Request {
    pub method: String,
    pub path: String,
    /// The query string as it came, without the question mark.
    pub query: String,
    /// Header names in lower case.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    pub fn cookie(&self, name: &str) -> Option<&str> {
        self.header("cookie")?.split(';').find_map(|part| {
            let (k, v) = part.split_once('=')?;
            (k.trim() == name).then_some(v.trim())
        })
    }

    pub fn param(&self, key: &str) -> Option<String> {
        pairs(&self.query).into_iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }
}

/// The answer. `log` is for the Worker's own log and never reaches the caller.
#[derive(Debug, Clone)]
pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub log: Option<String>,
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    pub fn with_header(mut self, name: &str, value: impl Into<String>) -> Response {
        self.headers.push((name.to_string(), value.into()));
        self
    }
}

/// Every JSON answer: never cached, never guessed to be anything else.
pub fn json(status: u16, body: &Value) -> Response {
    Response {
        status,
        headers: vec![
            ("content-type".into(), "application/json; charset=utf-8".into()),
            ("cache-control".into(), "no-store".into()),
            ("x-content-type-options".into(), "nosniff".into()),
        ],
        body: body.to_string(),
        log: None,
    }
}

pub fn empty(status: u16) -> Response {
    Response { status, headers: vec![("cache-control".into(), "no-store".into())], body: String::new(), log: None }
}

pub fn redirect(location: &str, set_cookies: Vec<String>) -> Response {
    let mut r = empty(302).with_header("location", location).with_header("referrer-policy", "no-referrer");
    for c in set_cookies {
        r = r.with_header("set-cookie", c);
    }
    r
}

/// Every cookie is Secure and SameSite=Lax; the pages and this Worker share the host.
pub fn set_cookie(name: &str, value: &str, max_age_s: i64, path: &str) -> String {
    format!("{name}={value}; Max-Age={}; Path={path}; Secure; SameSite=Lax; HttpOnly", max_age_s.max(0))
}

#[derive(Debug)]
pub enum Error {
    /// Answered as `{ "error": code }` with this status.
    Http(u16, &'static str),
    /// Stripe refused or could not be reached: 502.
    Stripe(String),
    /// Anything else: 500. The text goes to the log only.
    Internal(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn response(&self) -> Response {
        match self {
            Error::Http(status, code) => json(*status, &json!({ "error": code })),
            Error::Stripe(message) => Response { log: Some(message.clone()), ..json(502, &json!({ "error": "stripe" })) },
            Error::Internal(message) => Response { log: Some(message.clone()), ..json(500, &json!({ "error": "internal" })) },
        }
    }
}

/// The body as a JSON object. `max` is in bytes.
pub fn read_json(req: &Request, max: usize) -> Result<Value> {
    if !req.header("content-type").unwrap_or("").to_ascii_lowercase().starts_with("application/json") {
        return Err(Error::Http(415, "json_required"));
    }
    if req.body.len() > max {
        return Err(Error::Http(413, "too_large"));
    }
    match serde_json::from_slice::<Value>(&req.body) {
        Ok(v) if v.is_object() => Ok(v),
        _ => Err(Error::Http(400, "bad_json")),
    }
}

/// A call from this Worker to the login provider or to Stripe.
#[derive(Debug, Clone)]
pub struct Outgoing {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Incoming {
    pub status: u16,
    pub body: String,
}

/// How this Worker calls out: `fetch` in the Worker, a table of answers in a test.
#[allow(async_fn_in_trait)]
pub trait Http {
    async fn send(&self, request: Outgoing) -> std::result::Result<Incoming, String>;
}

/// The one piece of public-key cryptography: checking an RS256 signature (RSASSA-PKCS1-v1_5 with SHA-256) against a
/// key given as the `n` and `e` of its JWK. WebCrypto does it in the Worker.
#[allow(async_fn_in_trait)]
pub trait RsaVerify {
    async fn verify_rs256(&self, n: &str, e: &str, message: &[u8], signature: &[u8]) -> bool;
}
