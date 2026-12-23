//! The Cloudflare glue for keysmash.no's accounts and Keysmash Plus: the request in, the answer out, D1 as the
//! database, `fetch` for the calls to the login provider and to Stripe, and WebCrypto for the one RSA check.
//! Everything that decides something is in `keysmash-core`.

use js_sys::{Array, Object, Reflect, Uint8Array};
use keysmash_core::db::{Db, Row, Stmt, Val};
use keysmash_core::http::{Http, Incoming, Outgoing, Request as CoreRequest, Response as CoreResponse, RsaVerify};
use keysmash_core::util::Random;
use keysmash_core::{App, Config};
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;
use web_sys::{CryptoKey, SubtleCrypto};
use worker::{Context, D1Database, D1PreparedStatement, Env, Fetch, Headers, Method, Request, RequestInit, RequestRedirect, Response, Result, event};

/// Nothing this Worker is sent is larger than a Stripe event; more than this is not read.
const MAX_BODY: usize = 1_000_000;

struct D1(D1Database);

fn js(v: &Val) -> JsValue {
    match v {
        Val::Null => JsValue::NULL,
        // D1 takes numbers, not BigInt; every integer here is far below 2^53.
        Val::Int(i) => JsValue::from_f64(*i as f64),
        Val::Real(f) => JsValue::from_f64(*f),
        Val::Text(s) => JsValue::from_str(s),
    }
}

impl D1 {
    fn prepare(&self, sql: &str, params: &[Val]) -> std::result::Result<D1PreparedStatement, String> {
        self.0.prepare(sql).bind(&params.iter().map(js).collect::<Vec<_>>()).map_err(|e| e.to_string())
    }
}

impl Db for D1 {
    async fn query(&self, sql: &str, params: Vec<Val>) -> std::result::Result<Vec<Row>, String> {
        let r = self.prepare(sql, &params)?.all().await.map_err(|e| e.to_string())?;
        if let Some(e) = r.error() {
            return Err(e);
        }
        let rows = r.results::<serde_json::Value>().map_err(|e| e.to_string())?;
        Ok(rows.into_iter().filter_map(|v| if let serde_json::Value::Object(m) = v { Some(Row(m)) } else { None }).collect())
    }

    async fn exec(&self, sql: &str, params: Vec<Val>) -> std::result::Result<u64, String> {
        let r = self.prepare(sql, &params)?.run().await.map_err(|e| e.to_string())?;
        if let Some(e) = r.error() {
            return Err(e);
        }
        let changes = r.meta().map_err(|e| e.to_string())?.and_then(|m| m.changes);
        changes.map(|c| c as u64).ok_or_else(|| "D1 gave no change count".to_string())
    }

    async fn batch(&self, statements: Vec<Stmt>) -> std::result::Result<(), String> {
        let prepared = statements.iter().map(|(sql, params)| self.prepare(sql, params)).collect::<std::result::Result<Vec<_>, _>>()?;
        for r in self.0.batch(prepared).await.map_err(|e| e.to_string())? {
            if let Some(e) = r.error() {
                return Err(e);
            }
        }
        Ok(())
    }
}

struct Net;

impl Http for Net {
    async fn send(&self, request: Outgoing) -> std::result::Result<Incoming, String> {
        let e = |e: worker::Error| e.to_string();
        let headers = Headers::new();
        for (k, v) in &request.headers {
            headers.set(k, v).map_err(e)?;
        }
        let mut init = RequestInit::new();
        // A redirect is not followed: a secret goes to the address it was meant for or nowhere.
        init.with_method(Method::from(request.method.to_string())).with_headers(headers).with_redirect(RequestRedirect::Manual);
        if let Some(body) = &request.body {
            init.with_body(Some(JsValue::from_str(body)));
        }
        let mut res = Fetch::Request(Request::new_with_init(&request.url, &init).map_err(e)?).send().await.map_err(e)?;
        Ok(Incoming { status: res.status_code(), body: res.text().await.map_err(e)? })
    }
}

struct WebCrypto;

fn object(fields: &[(&str, JsValue)]) -> std::result::Result<Object, JsValue> {
    let o = Object::new();
    for (k, v) in fields {
        Reflect::set(&o, &JsValue::from_str(k), v)?;
    }
    Ok(o)
}

async fn verify_rs256(n: &str, e: &str, message: &[u8], signature: &[u8]) -> std::result::Result<bool, JsValue> {
    let crypto = Reflect::get(&js_sys::global(), &"crypto".into())?;
    let subtle: SubtleCrypto = Reflect::get(&crypto, &"subtle".into())?.unchecked_into();
    let algorithm = object(&[("name", "RSASSA-PKCS1-v1_5".into()), ("hash", "SHA-256".into())])?;
    let jwk = object(&[("kty", "RSA".into()), ("n", n.into()), ("e", e.into()), ("alg", "RS256".into()), ("ext", JsValue::TRUE)])?;
    let usages = Array::of1(&JsValue::from_str("verify"));
    let key: CryptoKey = JsFuture::from(subtle.import_key_with_object("jwk", &jwk, &algorithm, false, &usages)?).await?.unchecked_into();
    let ok = JsFuture::from(subtle.verify_with_object_and_js_u8_array_and_js_u8_array(
        &algorithm,
        &key,
        &Uint8Array::from(signature),
        &Uint8Array::from(message),
    )?)
    .await?;
    Ok(ok.as_bool() == Some(true))
}

impl RsaVerify for WebCrypto {
    async fn verify_rs256(&self, n: &str, e: &str, message: &[u8], signature: &[u8]) -> bool {
        // A key or a signature WebCrypto will not take is a signature that does not hold.
        verify_rs256(n, e, message, signature).await.unwrap_or(false)
    }
}

struct Rng;

impl Random for Rng {
    fn fill(&self, buf: &mut [u8]) {
        getrandom::fill(buf).expect("system randomness unavailable");
    }
}

fn config(env: &Env) -> Config {
    let var = |name: &str| env.var(name).map(|v| v.to_string()).unwrap_or_default();
    // A secret that is not set is an empty one, and the routes that need it refuse.
    let secret = |name: &str| env.secret(name).map(|v| v.to_string()).unwrap_or_default();
    Config {
        issuer: var("ISSUER").trim_end_matches('/').to_string(),
        client_id: var("OIDC_CLIENT_ID"),
        client_secret: secret("OIDC_CLIENT_SECRET"),
        public_url: var("PUBLIC_URL").trim_end_matches('/').to_string(),
        allowed_origins: var("ALLOWED_ORIGINS").split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
        plus: var("PLUS"),
        session_secret: secret("SESSION_SECRET"),
        stripe_secret_key: secret("STRIPE_SECRET_KEY"),
        stripe_webhook_secret: secret("STRIPE_WEBHOOK_SECRET"),
        stripe_price_lookup: var("STRIPE_PRICE_LOOKUP"),
    }
}

fn respond(res: CoreResponse) -> Result<Response> {
    let headers = Headers::new();
    for (k, v) in &res.headers {
        // append, not set: a login answers with two cookies.
        headers.append(k, v)?;
    }
    let body = if res.body.is_empty() { Response::empty()? } else { Response::ok(res.body)? };
    Ok(body.with_status(res.status).with_headers(headers))
}

#[event(fetch)]
async fn fetch(mut req: Request, env: Env, _ctx: Context) -> Result<Response> {
    let url = req.url()?;
    let method = req.method().to_string();
    let headers: Vec<(String, String)> = req.headers().entries().map(|(k, v)| (k.to_ascii_lowercase(), v)).collect();
    let declared = headers.iter().find(|(k, _)| k == "content-length").and_then(|(_, v)| v.parse::<usize>().ok()).unwrap_or(0);
    let body = if matches!(method.as_str(), "GET" | "HEAD" | "OPTIONS") {
        Vec::new()
    } else if declared > MAX_BODY {
        return respond(keysmash_core::http::Error::Http(413, "too_large").response());
    } else {
        req.bytes().await?
    };
    let request = CoreRequest { method, path: url.path().to_string(), query: url.query().unwrap_or("").to_string(), headers, body };

    let cfg = config(&env);
    let db = D1(env.d1("DB")?);
    let app = App { cfg: &cfg, db: &db, http: &Net, rsa: &WebCrypto, rng: &Rng, now: js_sys::Date::now() as i64 };
    let res = app.handle(&request).await;
    if let Some(log) = &res.log {
        // Never the request, a cookie or a body: only what went wrong.
        worker::console_error!("{} {}: {log}", request.method, request.path);
    }
    respond(res)
}
