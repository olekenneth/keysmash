//! Keysmash Plus: one payment at Stripe, for good. Stripe has the card and the e-mail address for the receipt; this
//! Worker keeps the Checkout Session id, the payment intent id and the amount.
//!
//! The Stripe account is shared with other products of the owner. Everything of ours is marked with metadata
//! product = "keysmash-plus", and events about anything else are answered 200 and left alone.

use serde_json::Value;

use crate::http::{Error, Http, Outgoing};
use crate::util::{form, hmac_hex, same_secret, sha256_hex};

pub const PRODUCT: &str = "keysmash-plus";
const API: &str = "https://api.stripe.com/v1";

pub struct StripeEnv<'a> {
    pub secret_key: &'a str,
    /// The price is found by its lookup key, so test and live keys need no other configuration.
    pub price_lookup: &'a str,
}

#[derive(Debug)]
pub struct StripeError {
    pub status: u16,
    pub code: String,
    pub message: String,
}

impl StripeError {
    pub fn missing(&self) -> bool {
        self.status == 404 || self.code == "resource_missing"
    }
}

impl From<StripeError> for Error {
    fn from(e: StripeError) -> Error {
        Error::Stripe(format!("stripe {} {} {}", e.status, e.code, e.message).trim().to_string())
    }
}

async fn call(
    env: &StripeEnv<'_>,
    http: &impl Http,
    method: &'static str,
    path: &str,
    fields: &[(&str, &str)],
    idempotency_key: Option<&str>,
) -> Result<Value, StripeError> {
    let get = method == "GET";
    let body = form(fields);
    let mut headers = vec![("authorization".to_string(), format!("Bearer {}", env.secret_key))];
    if !get {
        headers.push(("content-type".into(), "application/x-www-form-urlencoded".into()));
    }
    if let Some(key) = idempotency_key {
        headers.push(("idempotency-key".into(), key.to_string()));
    }
    let url = if get && !body.is_empty() { format!("{API}{path}?{body}") } else { format!("{API}{path}") };
    let res = http.send(Outgoing { method, url, headers, body: (!get).then_some(body) }).await.map_err(|e| StripeError {
        status: 0,
        code: "unreachable".into(),
        message: e,
    })?;
    let data: Value = serde_json::from_str(&res.body).unwrap_or(Value::Null);
    if !(200..300).contains(&res.status) {
        let field = |k: &str| data.get("error").and_then(|e| e.get(k)).and_then(Value::as_str).unwrap_or("").to_string();
        return Err(StripeError { status: res.status, code: field("code"), message: field("message") });
    }
    Ok(data)
}

/// The price, and the tax rate that goes on it (25 % VAT, inside the price, so the receipt shows the VAT). The id of
/// the tax rate is in the price's metadata (scripts/stripe-setup.mjs puts it there), so test and live mode each
/// have their own without any configuration here.
async fn price(env: &StripeEnv<'_>, http: &impl Http) -> Result<(String, Option<String>), Error> {
    let r = call(env, http, "GET", "/prices", &[("lookup_keys[]", env.price_lookup), ("active", "true"), ("limit", "1")], None).await?;
    let id = r
        .pointer("/data/0/id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| Error::Stripe("the price is not set up at Stripe (scripts/stripe-setup.mjs)".into()))?;
    let tax = r.pointer("/data/0/metadata/tax_rate").and_then(Value::as_str).filter(|t| t.starts_with("txr_")).map(str::to_string);
    Ok((id, tax))
}

/// The form of a Checkout Session for one Keysmash Plus. The user id rides along, so the webhook knows whose it is.
pub fn checkout_form(price: &str, tax_rate: Option<&str>, user_id: &str, site: &str) -> Vec<(String, String)> {
    let mut fields: Vec<(String, String)> = [
        ("mode", "payment"),
        ("line_items[0][price]", price),
        ("line_items[0][quantity]", "1"),
        ("allow_promotion_codes", "true"),
        ("client_reference_id", user_id),
        ("metadata[user_id]", user_id),
        ("metadata[product]", PRODUCT),
        ("payment_intent_data[metadata][user_id]", user_id),
        ("payment_intent_data[metadata][product]", PRODUCT),
        ("locale", "auto"),
        ("success_url", &format!("{site}/?plus=ok&session={{CHECKOUT_SESSION_ID}}")),
        ("cancel_url", &format!("{site}/?plus=cancel")),
    ]
    .iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();
    if let Some(tax) = tax_rate {
        fields.push(("line_items[0][tax_rates][0]".into(), tax.to_string()));
    }
    fields
}

/// How long two requests for a Checkout page from one user count as the same click.
const CLICK_MS: i64 = 10 * 60_000;

/// A Checkout page for the user. A second request within ten minutes gets the same session back from Stripe.
pub async fn checkout(env: &StripeEnv<'_>, http: &impl Http, user_id: &str, site: &str, now: i64) -> Result<String, Error> {
    let (price, tax) = price(env, http).await?;
    let fields = checkout_form(&price, tax.as_deref(), user_id, site);
    let fields: Vec<(&str, &str)> = fields.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let key = sha256_hex(&format!("keysmash-checkout:{user_id}:{price}:{site}:{}", now.div_euclid(CLICK_MS)));
    let r = call(env, http, "POST", "/checkout/sessions", &fields, Some(&key)).await?;
    r.get("url").and_then(Value::as_str).map(str::to_string).ok_or_else(|| Error::Stripe("no url in the Checkout Session".into()))
}

/// What Stripe says about a Checkout Session right now.
#[derive(Debug, Clone, PartialEq)]
pub struct Session {
    pub id: String,
    /// `client_reference_id`: the user who started it.
    pub user_id: Option<String>,
    /// Marked as Keysmash Plus.
    pub ours: bool,
    /// Finished and paid, as a single payment.
    pub paid: bool,
    /// The payment has been paid back in full since.
    pub refunded: bool,
    /// None when nothing was charged (a promotion code for the whole price).
    pub payment_intent: Option<String>,
    pub amount: i64,
    pub currency: String,
}

fn id_of(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(s.clone()),
        other => other.get("id").and_then(Value::as_str).map(str::to_string),
    }
}

pub fn session_of(v: &Value) -> Session {
    let text = |k: &str| v.get(k).and_then(Value::as_str);
    Session {
        id: text("id").unwrap_or("").to_string(),
        user_id: text("client_reference_id").map(str::to_string),
        ours: v.pointer("/metadata/product").and_then(Value::as_str) == Some(PRODUCT),
        paid: text("mode") == Some("payment") && text("status") == Some("complete") && text("payment_status") == Some("paid"),
        refunded: v.pointer("/payment_intent/latest_charge/refunded").and_then(Value::as_bool) == Some(true),
        payment_intent: id_of(v.get("payment_intent")),
        amount: v.get("amount_total").and_then(Value::as_i64).unwrap_or(0),
        currency: text("currency").unwrap_or("").to_string(),
    }
}

/// Asks Stripe about a Checkout Session. Webhooks may come twice, late or in the wrong order, so an event is only a
/// reason to ask; the answer is what gets stored. None when Stripe does not know the session.
pub async fn fetch_session(env: &StripeEnv<'_>, http: &impl Http, id: &str) -> Result<Option<Session>, Error> {
    match call(env, http, "GET", &format!("/checkout/sessions/{}", crate::util::enc(id)), &[("expand[]", "payment_intent.latest_charge")], None).await {
        Ok(v) => Ok(Some(session_of(&v))),
        Err(e) if e.missing() => Ok(None),
        Err(e) => Err(e.into()),
    }
}

#[derive(Debug, Clone)]
pub struct Event {
    pub id: String,
    pub kind: String,
    pub object: Value,
}

const TOLERANCE_S: i64 = 300;

/// Checks the Stripe-Signature header (HMAC-SHA256 over "t.body", not older than five minutes) and returns the event.
pub fn read_event(body: &[u8], header: Option<&str>, secret: &str, now: i64) -> Option<Event> {
    let header = header?;
    if secret.is_empty() {
        return None;
    }
    let mut t = "";
    let mut given = Vec::new();
    for part in header.split(',') {
        match part.split_once('=') {
            Some((k, v)) if k.trim() == "t" => t = v,
            Some((k, v)) if k.trim() == "v1" && !v.is_empty() => given.push(v),
            _ => {}
        }
    }
    if t.is_empty() || !t.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let at: i64 = t.parse().ok()?;
    if (now / 1000 - at).abs() > TOLERANCE_S {
        return None;
    }
    let mut signed = format!("{t}.").into_bytes();
    signed.extend_from_slice(body);
    let expected = hmac_hex(secret, &signed);
    // Every candidate is compared, so the number of them does not show which one matched.
    if !given.iter().fold(false, |ok, g| same_secret(g, &expected) | ok) {
        return None;
    }
    let e: Value = serde_json::from_slice(body).ok()?;
    let object = e.pointer("/data/object").filter(|o| o.is_object())?.clone();
    Some(Event { id: e.get("id")?.as_str()?.to_string(), kind: e.get("type")?.as_str()?.to_string(), object })
}

/// A `charge.refunded` event's charge: whether it is paid back in full, its payment intent, and whose it says it is.
#[derive(Debug, Clone, PartialEq)]
pub struct Refund {
    pub full: bool,
    pub payment_intent: Option<String>,
    /// The metadata says Keysmash Plus (copied from the payment intent to the charge by Stripe).
    pub ours: bool,
    pub user_id: Option<String>,
}

pub fn refund_of(charge: &Value) -> Refund {
    Refund {
        full: charge.get("refunded").and_then(Value::as_bool) == Some(true),
        payment_intent: id_of(charge.get("payment_intent")),
        ours: charge.pointer("/metadata/product").and_then(Value::as_str) == Some(PRODUCT),
        user_id: charge.pointer("/metadata/user_id").and_then(Value::as_str).map(str::to_string),
    }
}
