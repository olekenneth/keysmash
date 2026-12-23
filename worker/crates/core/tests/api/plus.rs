use std::collections::HashMap;

use keysmash_core::stripe::{read_event, session_of};
use keysmash_core::util::hmac_hex;
use serde_json::json;

use crate::common::*;

const CS: &str = "cs_test_0123456789";

fn confirm(w: &World, cookie: &str, session: &str) -> Res {
    w.get(&format!("/api/plus/confirm?session={session}"), cookie)
}

#[test]
fn checkout_needs_a_login_and_sends_stripe_the_right_form() {
    let mut w = World::new();
    assert_eq!(w.call("POST", "/api/plus/checkout", Opt::default()).error(), (401, "login_required".into()));
    assert!(w.net.stripe_calls().is_empty());

    let a = w.login("a");
    let id = w.user_id("a");
    // no body and no content type are needed
    let buy = w.call("POST", "/api/plus/checkout", Opt { cookie: Some(a.clone()), ..Opt::default() });
    assert_eq!(buy.json(), json!({ "url": "https://checkout.stripe.com/c/pay/x" }));
    let calls = w.net.stripe_calls();
    assert_eq!(calls.len(), 2);
    assert_eq!((calls[0].0.as_str(), calls[0].1.as_str()), ("GET", "/prices"));
    assert_eq!(
        calls[0].2,
        vec![("lookup_keys[]".to_string(), "keysmash_plus_lifetime".to_string()), ("active".into(), "true".into()), ("limit".into(), "1".into())]
    );
    assert_eq!((calls[1].0.as_str(), calls[1].1.as_str()), ("POST", "/checkout/sessions"));
    let form: HashMap<String, String> = calls[1].2.iter().cloned().collect();
    let expected = [
        ("mode", "payment"),
        ("line_items[0][price]", "price_1"),
        ("line_items[0][quantity]", "1"),
        // 25 % VAT inside the price: its id comes from the price's metadata
        ("line_items[0][tax_rates][0]", "txr_1"),
        ("allow_promotion_codes", "true"),
        ("client_reference_id", id.as_str()),
        ("metadata[user_id]", id.as_str()),
        ("metadata[product]", "keysmash-plus"),
        ("payment_intent_data[metadata][user_id]", id.as_str()),
        ("payment_intent_data[metadata][product]", "keysmash-plus"),
        ("locale", "auto"),
        ("success_url", "https://keysmash.no/?plus=ok&session={CHECKOUT_SESSION_ID}"),
        ("cancel_url", "https://keysmash.no/?plus=cancel"),
    ];
    for (k, v) in expected {
        assert_eq!(form.get(k).map(String::as_str), Some(v), "{k}");
    }
    assert_eq!(form.len(), expected.len(), "{form:?}");
    // on the wire the braces of the placeholder are escaped like everything else
    let sent = w.net.calls.borrow().last().unwrap().clone();
    assert!(sent.body.as_deref().unwrap().contains("session%3D%7BCHECKOUT_SESSION_ID%7D"));
    assert!(sent.headers.contains(&("content-type".to_string(), "application/x-www-form-urlencoded".to_string())));

    // a double click is one session at Stripe: the same idempotency key. Another user, or a later try, has another
    let key = |i: usize| {
        w.net
            .calls
            .borrow()
            .iter()
            .filter(|c| c.url.ends_with("/checkout/sessions"))
            .nth(i)
            .unwrap()
            .headers
            .iter()
            .find(|(k, _)| k == "idempotency-key")
            .unwrap()
            .1
            .clone()
    };
    w.call("POST", "/api/plus/checkout", Opt { cookie: Some(a.clone()), at: Some(NOW + 2000), ..Opt::default() });
    let b = w.login("b");
    w.call("POST", "/api/plus/checkout", Opt { cookie: Some(b.clone()), ..Opt::default() });
    w.call("POST", "/api/plus/checkout", Opt { cookie: Some(a.clone()), at: Some(NOW + 20 * MIN), ..Opt::default() });
    assert_eq!(key(0).len(), 64);
    assert_eq!(key(0), key(1));
    assert_ne!(key(0), key(2));
    assert_ne!(key(0), key(3));

    // who has Plus cannot buy it again
    w.give_plus("a");
    assert_eq!(w.call("POST", "/api/plus/checkout", Opt { cookie: Some(a.clone()), ..Opt::default() }).error(), (409, "already_plus".into()));

    // the switch: "preview" sells like "on"; anything else does not, and Stripe is not asked
    w.cfg.plus = "preview".into();
    assert_eq!(w.call("POST", "/api/plus/checkout", Opt { cookie: Some(b.clone()), ..Opt::default() }).status(), 200);
    let before = w.net.stripe_calls().len();
    for off in ["off", "", "ON"] {
        w.cfg.plus = off.into();
        assert_eq!(w.call("POST", "/api/plus/checkout", Opt { cookie: Some(b.clone()), ..Opt::default() }).error(), (503, "plus_off".into()), "{off:?}");
    }
    w.cfg.plus = "on".into();
    w.cfg.stripe_secret_key = String::new();
    assert_eq!(w.call("POST", "/api/plus/checkout", Opt { cookie: Some(b.clone()), ..Opt::default() }).error(), (503, "plus_off".into()));
    assert_eq!(w.net.stripe_calls().len(), before);
    w.cfg.stripe_secret_key = "sk_test_x".into();
    // Stripe is down: a 502, and nothing of Stripe's answer in ours
    w.net.stripe_down.set(true);
    let down = w.call("POST", "/api/plus/checkout", Opt { cookie: Some(b), ..Opt::default() });
    assert_eq!(down.error(), (502, "stripe".into()));
    assert!(down.0.log.as_deref().unwrap().contains("down"));
}

#[test]
fn the_webhook_takes_only_what_stripe_signed_just_now() {
    let w = World::new();
    w.login("a");
    let id = w.user_id("a");
    w.stripe_session(CS, &id, json!({}));
    let event = completed("evt_1", CS);
    assert_eq!(w.webhook_with(&event, "whsec_other", NOW).error(), (400, "bad_signature".into()));
    assert_eq!(w.webhook_with(&event, WHSEC, NOW - 10 * MIN).error(), (400, "bad_signature".into()));
    assert_eq!(w.webhook_with(&event, WHSEC, NOW + 10 * MIN).error(), (400, "bad_signature".into()));
    let raw = event.to_string();
    let post = |signature: Option<String>, body: &str| {
        let mut headers = vec![("content-type", "application/json".to_string())];
        if let Some(s) = signature {
            headers.push(("stripe-signature", s));
        }
        w.call("POST", "/stripe/webhook", Opt { raw: Some(body.as_bytes().to_vec()), no_origin: true, headers, ..Opt::default() })
    };
    let t = NOW / 1000;
    let v1 = hmac_hex(WHSEC, format!("{t}.{raw}").as_bytes());
    assert_eq!(post(None, &raw).status(), 400);
    assert_eq!(post(Some(format!("t={t}")), &raw).status(), 400);
    assert_eq!(post(Some(format!("v1={v1}")), &raw).status(), 400);
    assert_eq!(post(Some(format!("t={t},v1=")), &raw).status(), 400);
    assert_eq!(post(Some(format!("t={t},v0={v1}")), &raw).status(), 400);
    assert_eq!(post(Some(format!("t={},v1={v1}", t + 1)), &raw).status(), 400);
    // signed, but the body was changed on the way
    assert_eq!(post(Some(format!("t={t},v1={v1}")), &raw.replace("evt_1", "evt_2")).status(), 400);
    assert_eq!(w.db.count("purchases"), 0);
    assert!(w.net.stripe_calls().is_empty());
    // two secrets are live while one is rolled: one good v1 among several is enough
    assert_eq!(post(Some(format!("t={t},v1={},v1={v1}", "0".repeat(64))), &raw).json(), json!({ "ok": true }));
    assert_eq!(w.db.count("purchases"), 1);

    // without a webhook secret nothing is taken, whatever it is signed with
    let mut w = World::new();
    w.cfg.stripe_webhook_secret = String::new();
    assert_eq!(w.webhook_with(&event, "", NOW).status(), 400);

    // the check on its own: signed JSON that is not an event is not one
    let signed = |body: &str| format!("t={t},v1={}", hmac_hex(WHSEC, format!("{t}.{body}").as_bytes()));
    assert!(read_event(raw.as_bytes(), Some(&signed(&raw)), WHSEC, NOW).is_some());
    for body in ["{}", "[]", "not json", "{\"id\":\"e\",\"type\":\"t\"}", "{\"id\":\"e\",\"type\":\"t\",\"data\":{\"object\":1}}"] {
        assert!(read_event(body.as_bytes(), Some(&signed(body)), WHSEC, NOW).is_none(), "{body}");
    }
}

#[test]
fn a_paid_checkout_gives_plus_once() {
    let w = World::new();
    let a = w.login("a");
    let b = w.login("b");
    let id = w.user_id("a");
    w.stripe_session(CS, &id, json!({}));
    assert!(!w.has_plus(&a));
    assert_eq!(w.webhook(&completed("evt_1", CS)).json(), json!({ "ok": true }));
    // Stripe was asked about the session, with the charge, rather than the event being believed
    let calls = w.net.stripe_calls();
    assert_eq!(calls.len(), 1);
    assert_eq!((calls[0].0.as_str(), calls[0].1.as_str()), ("GET", "/checkout/sessions/cs_test_0123456789"));
    assert_eq!(calls[0].2, vec![("expand[]".to_string(), "payment_intent.latest_charge".to_string())]);
    assert_eq!(w.get("/api/me", &a).json()["user"]["plusSince"], json!(NOW));
    assert!(!w.has_plus(&b));
    let p = &w.db.rows("SELECT * FROM purchases")[0];
    assert_eq!(
        (p.text("id"), p.text("user_id"), p.text("payment_intent"), p.int("amount"), p.text("currency"), p.text("status"), p.int("at")),
        (CS.into(), id.clone(), format!("pi_{CS}"), 4900, "nok".into(), "paid".into(), NOW)
    );
    assert_eq!(w.db.rows("SELECT id, at FROM stripe_events").iter().map(|r| (r.text("id"), r.int("at"))).collect::<Vec<_>>(), vec![("evt_1".to_string(), NOW)]);

    // the same event again: answered, and nothing is asked or written
    let again = w.webhook_at(&completed("evt_1", CS), NOW + MIN);
    assert_eq!(again.json(), json!({ "ok": true, "ignored": "seen" }));
    assert_eq!(w.net.stripe_calls().len(), 1);
    // another event about the same session (Stripe sends more than one kind): still one purchase, the same day
    let mut other = completed("evt_2", CS);
    other["type"] = json!("checkout.session.async_payment_succeeded");
    assert_eq!(w.webhook_at(&other, NOW + DAY).json(), json!({ "ok": true }));
    assert_eq!(w.db.count("purchases"), 1);
    assert_eq!(w.get("/api/me", &a).json()["user"]["plusSince"], json!(NOW));
    // events older than a month are forgotten when a new one is remembered
    w.stripe_session("cs_test_later00000", &w.user_id("b"), json!({}));
    assert_eq!(w.webhook_at(&completed("evt_3", "cs_test_later00000"), NOW + 40 * DAY).json(), json!({ "ok": true }));
    assert_eq!(w.db.rows("SELECT id FROM stripe_events").iter().map(|r| r.text("id")).collect::<Vec<_>>(), vec!["evt_3"]);
    assert!(w.has_plus(&b));
}

#[test]
fn events_about_other_products_and_unfinished_payments_are_left_alone() {
    let w = World::new();
    let a = w.login("a");
    let id = w.user_id("a");
    let ignored = |res: Res, why: &str| assert_eq!(res.json(), json!({ "ok": true, "ignored": why }));

    // another product on the same Stripe account: answered 200 without asking Stripe or writing anything
    ignored(w.webhook(&json!({ "id": "e1", "type": "checkout.session.completed", "data": { "object": { "id": "cs_test_other00000", "metadata": { "product": "another-product", "user_id": id } } } })), "not ours");
    ignored(w.webhook(&json!({ "id": "e2", "type": "checkout.session.completed", "data": { "object": { "id": "cs_test_other00000" } } })), "not ours");
    ignored(w.webhook(&json!({ "id": "e3", "type": "charge.refunded", "data": { "object": { "id": "ch_1", "refunded": true, "payment_intent": "pi_other", "metadata": { "product": "another-product", "user_id": id } } } })), "not ours");
    ignored(
        w.webhook(
            &json!({ "id": "e4", "type": "charge.refunded", "data": { "object": { "id": "ch_1", "refunded": true, "payment_intent": null, "metadata": {} } } }),
        ),
        "not ours",
    );
    ignored(w.webhook(&json!({ "id": "e5", "type": "customer.subscription.updated", "data": { "object": { "id": "sub_1", "metadata": { "product": "keysmash-plus" } } } })), "type");
    assert!(w.net.stripe_calls().is_empty());

    // the event says it is ours, Stripe says it is not (or knows nothing of it)
    w.stripe_session("cs_test_forged0000", &id, json!({ "metadata": { "product": "another-product", "user_id": id } }));
    ignored(w.webhook(&completed("e6", "cs_test_forged0000")), "not ours");
    ignored(w.webhook(&completed("e7", "cs_test_unknown000")), "gone");
    w.stripe_session("cs_test_nobody0000", &id, json!({ "client_reference_id": null }));
    ignored(w.webhook(&completed("e8", "cs_test_nobody0000")), "not ours");

    // ours, but not paid: open, a payment that takes days, a subscription, or paid back since
    for (n, extra) in [
        json!({ "status": "open", "payment_status": "unpaid" }),
        json!({ "payment_status": "unpaid" }),
        json!({ "payment_status": "no_payment_required" }),
        json!({ "mode": "subscription" }),
        json!({ "payment_intent": { "id": "pi_1", "latest_charge": { "id": "ch_1", "refunded": true } } }),
    ]
    .into_iter()
    .enumerate()
    {
        w.stripe_session(CS, &id, extra);
        ignored(w.webhook(&completed(&format!("u{n}"), CS)), "not paid");
    }
    assert_eq!(w.db.count("purchases"), 0);
    assert_eq!(w.db.count("stripe_events"), 0);
    assert!(!w.has_plus(&a));
    // the slow payment comes in: the event that says so gives Plus
    w.stripe_session(CS, &id, json!({}));
    let mut late = completed("u9", CS);
    late["type"] = json!("checkout.session.async_payment_succeeded");
    assert_eq!(w.webhook(&late).json(), json!({ "ok": true }));
    assert!(w.has_plus(&a));

    // paid by someone whose account is gone: recorded without a user, and nobody gets Plus
    w.stripe_session("cs_test_gone000000", "u_gone", json!({}));
    assert_eq!(w.webhook(&completed("e9", "cs_test_gone000000")).json(), json!({ "ok": true }));
    assert_eq!(w.db.rows("SELECT user_id FROM purchases WHERE id = 'cs_test_gone000000'")[0].opt_text("user_id"), None);
    assert_eq!(w.db.count("users"), 1);
}

#[test]
fn an_event_that_could_not_be_handled_comes_again_and_works() {
    let mut w = World::new();
    let a = w.login("a");
    w.stripe_session(CS, &w.user_id("a"), json!({}));
    // Stripe does not answer: 502, so the event is sent again; nothing is remembered of it
    w.net.stripe_down.set(true);
    assert_eq!(w.webhook(&completed("evt_1", CS)).error(), (502, "stripe".into()));
    assert_eq!(w.db.count("stripe_events"), 0);
    // the Worker has no key for Stripe: 503, the same
    w.net.stripe_down.set(false);
    w.cfg.stripe_secret_key = String::new();
    assert_eq!(w.webhook(&completed("evt_1", CS)).status(), 503);
    w.cfg.stripe_secret_key = "sk_test_x".into();
    assert!(!w.has_plus(&a));
    assert_eq!(w.webhook(&completed("evt_1", CS)).json(), json!({ "ok": true }));
    assert!(w.has_plus(&a));
    // Plus is given whatever the switch says: the money has been paid
    w.cfg.plus = "off".into();
    let b = w.login("b");
    w.stripe_session("cs_test_bbbbbbbbbb", &w.user_id("b"), json!({}));
    assert_eq!(w.webhook(&completed("evt_2", "cs_test_bbbbbbbbbb")).json(), json!({ "ok": true }));
    assert!(w.has_plus(&b));
}

#[test]
fn a_full_refund_takes_plus_away() {
    let w = World::new();
    let a = w.login("a");
    let b = w.login("b");
    let (id_a, id_b) = (w.user_id("a"), w.user_id("b"));
    w.stripe_session(CS, &id_a, json!({}));
    w.stripe_session("cs_test_bbbbbbbbbb", &id_b, json!({}));
    w.webhook(&completed("evt_1", CS));
    w.webhook(&completed("evt_2", "cs_test_bbbbbbbbbb"));
    assert!(w.has_plus(&a) && w.has_plus(&b));

    // a part of it paid back: nothing changes
    assert_eq!(w.webhook(&refunded("evt_3", CS, &id_a, false)).json(), json!({ "ok": true, "ignored": "partial" }));
    assert!(w.has_plus(&a));
    // all of it: Plus is gone for that user only, and the purchase says why
    assert_eq!(w.webhook(&refunded("evt_4", CS, &id_a, true)).json(), json!({ "ok": true }));
    assert!(!w.has_plus(&a));
    assert!(w.has_plus(&b));
    assert_eq!(
        w.db.rows("SELECT id, status FROM purchases ORDER BY id").iter().map(|r| (r.text("id"), r.text("status"))).collect::<Vec<_>>(),
        vec![(CS.to_string(), "refunded".to_string()), ("cs_test_bbbbbbbbbb".to_string(), "paid".to_string())]
    );
    assert_eq!(w.webhook(&refunded("evt_4", CS, &id_a, true)).json(), json!({ "ok": true, "ignored": "seen" }));
    assert!(w.net.stripe_calls().iter().all(|c| c.0 == "GET" && c.1.starts_with("/checkout/sessions/")), "a refund needs no call to Stripe");

    // the old session cannot give Plus back: not by the page, and not by a late event
    w.stripe_session(CS, &id_a, json!({ "payment_intent": { "id": format!("pi_{CS}"), "latest_charge": { "id": "ch_1", "refunded": true } } }));
    assert_eq!(w.get(&format!("/api/plus/confirm?session={CS}"), &a).json(), json!({ "plus": false }));
    assert_eq!(w.webhook(&completed("evt_5", CS)).json(), json!({ "ok": true, "ignored": "not paid" }));
    // nor when Stripe's answer does not show the refund: our own row does
    w.stripe_session(CS, &id_a, json!({}));
    assert_eq!(w.get(&format!("/api/plus/confirm?session={CS}"), &a).json(), json!({ "plus": false }));
    assert_eq!(w.webhook(&completed("evt_6", CS)).json(), json!({ "ok": true }));
    assert!(!w.has_plus(&a));

    // buying again works, and then a refund of the first payment once more does not take the second away
    w.stripe_session("cs_test_again00000", &id_a, json!({}));
    w.webhook(&completed("evt_7", "cs_test_again00000"));
    assert!(w.has_plus(&a));
    assert_eq!(w.webhook(&refunded("evt_8", CS, &id_a, true)).json(), json!({ "ok": true }));
    assert!(w.has_plus(&a));

    // a refund that comes before the purchase was ever recorded here: Plus is not given afterwards
    let c = w.login("c");
    let id_c = w.user_id("c");
    w.give_plus("c");
    assert_eq!(w.webhook(&refunded("evt_9", "cs_test_cccccccccc", &id_c, true)).json(), json!({ "ok": true }));
    assert!(!w.has_plus(&c));
    // a charge whose metadata is gone is still known by its payment intent
    let mut bare = refunded("evt_10", "cs_test_bbbbbbbbbb", &id_b, true);
    bare["data"]["object"]["metadata"] = json!({});
    assert_eq!(w.webhook(&bare).json(), json!({ "ok": true }));
    assert!(!w.has_plus(&b));
}

#[test]
fn back_from_checkout_the_page_confirms_its_own_session_only() {
    let mut w = World::new();
    let a = w.login("a");
    let b = w.login("b");
    let id = w.user_id("a");
    w.stripe_session(CS, &id, json!({}));

    assert_eq!(w.call("GET", &format!("/api/plus/confirm?session={CS}"), Opt::default()).error(), (401, "login_required".into()));
    for bad in ["", "../x", "cs_", "cs_short", "sub_0123456789abc", "cs_test_012345678%2F..", "cs_test_0123456789%3Fexpand"] {
        assert_eq!(confirm(&w, &a, bad).error(), (400, "bad_session".into()), "{bad}");
    }
    assert_eq!(w.get("/api/plus/confirm", &a).error(), (400, "bad_session".into()));
    assert!(w.net.stripe_calls().is_empty());

    // somebody else's session gives nothing
    assert_eq!(confirm(&w, &b, CS).json(), json!({ "plus": false }));
    assert!(!w.has_plus(&b) && !w.has_plus(&a));
    assert_eq!(w.db.count("purchases"), 0);
    // a session Stripe does not know, one of another product, and one that is not paid
    assert_eq!(confirm(&w, &a, "cs_test_unknown000").json(), json!({ "plus": false }));
    w.stripe_session("cs_test_other00000", &id, json!({ "metadata": { "product": "another-product" } }));
    assert_eq!(confirm(&w, &a, "cs_test_other00000").json(), json!({ "plus": false }));
    w.stripe_session("cs_test_open000000", &id, json!({ "status": "open", "payment_status": "unpaid" }));
    assert_eq!(confirm(&w, &a, "cs_test_open000000").json(), json!({ "plus": false }));
    assert!(!w.has_plus(&a));

    // its own: Plus at once, recorded like the webhook does it (which then finds nothing left to do)
    let n = w.net.stripe_calls().len();
    assert_eq!(confirm(&w, &a, CS).json(), json!({ "plus": true }));
    assert!(w.has_plus(&a));
    assert_eq!(w.db.count("purchases"), 1);
    assert_eq!(w.webhook(&completed("evt_1", CS)).json(), json!({ "ok": true }));
    assert_eq!(w.db.count("purchases"), 1);
    // asked again (the page is reloaded): answered without Stripe
    let n2 = w.net.stripe_calls().len();
    assert_eq!(n2, n + 2);
    assert_eq!(confirm(&w, &a, CS).json(), json!({ "plus": true }));
    assert_eq!(w.net.stripe_calls().len(), n2);

    // a code for the whole price: paid, with no payment intent
    w.stripe_session("cs_test_free000000", &w.user_id("b"), json!({ "payment_intent": null, "amount_total": 0 }));
    w.cfg.plus = "off".into();
    assert_eq!(confirm(&w, &b, "cs_test_free000000").json(), json!({ "plus": true }));
    let free = &w.db.rows("SELECT payment_intent, amount FROM purchases WHERE id = 'cs_test_free000000'")[0];
    assert_eq!((free.opt_text("payment_intent"), free.int("amount")), (None, 0));
    // a refund of some charge without a payment intent must not match the rows that have none
    assert_eq!(
        w.webhook(
            &json!({ "id": "e", "type": "charge.refunded", "data": { "object": { "id": "ch_x", "refunded": true, "payment_intent": null, "metadata": {} } } })
        )
        .json(),
        json!({ "ok": true, "ignored": "not ours" })
    );
    assert!(w.has_plus(&b));
}

#[test]
fn what_stripe_says_about_a_session() {
    let s = session_of(
        &json!({ "id": "cs_1", "mode": "payment", "status": "complete", "payment_status": "paid", "client_reference_id": "u_1", "amount_total": 4900, "currency": "nok", "metadata": { "product": "keysmash-plus" }, "payment_intent": "pi_1" }),
    );
    assert!(s.ours && s.paid && !s.refunded);
    assert_eq!((s.user_id.as_deref(), s.payment_intent.as_deref(), s.amount, s.currency.as_str()), (Some("u_1"), Some("pi_1"), 4900, "nok"));
    let empty = session_of(&json!({}));
    assert!(!empty.ours && !empty.paid && empty.user_id.is_none() && empty.payment_intent.is_none());
}
