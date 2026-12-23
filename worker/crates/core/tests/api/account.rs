use serde_json::json;

use crate::common::*;

#[test]
fn me_says_who_is_logged_in() {
    let mut w = World::new();
    let out = w.call("GET", "/api/me", Opt::default());
    assert_eq!(out.status(), 200);
    assert_eq!(out.json(), json!({ "user": null, "plus": "on" }));
    assert_eq!(out.header("cache-control"), Some("no-store"));
    assert_eq!(out.header("content-type"), Some("application/json; charset=utf-8"));
    assert!(out.set_cookies().is_empty());

    let cookie = w.login("a");
    let id = w.user_id("a");
    assert!(id.starts_with("u_") && id.len() > 20);
    let me = w.get("/api/me", &cookie);
    assert_eq!(
        me.json(),
        json!({ "user": { "id": id, "plus": false, "plusSince": null, "createdAt": NOW, "nick": null }, "plus": "on", "price": { "amount": 4900, "currency": "nok" } })
    );
    assert!(me.set_cookies().is_empty());
    assert_eq!(me.header("access-control-allow-origin"), Some(SITE));

    w.give_plus("a");
    assert_eq!(w.get("/api/me", &cookie).json()["user"], json!({ "id": id, "plus": true, "plusSince": NOW, "createdAt": NOW, "nick": null }));

    // the switch is passed on as it is set; whoever has Plus keeps it
    w.cfg.plus = "preview".into();
    assert_eq!(w.get("/api/me", &cookie).json()["plus"], "preview");
    w.cfg.plus = "off".into();
    let off = w.get("/api/me", &cookie).json();
    assert_eq!((off["plus"].as_str(), off["user"]["plus"].as_bool()), (Some("off"), Some(true)));
    assert_eq!(w.call("GET", "/api/me", Opt::default()).json(), json!({ "user": null, "plus": "off" }));
}

#[test]
fn a_session_lasts_ninety_days_from_its_last_use() {
    let w = World::new();
    let cookie = w.login("a");
    let at = |days: i64| w.call("GET", "/api/me", Opt { cookie: Some(cookie.clone()), at: Some(NOW + days * DAY), ..Opt::default() });
    // used within the first day: nothing is written
    assert!(at(0).set_cookies().is_empty());
    // used after sixty days: ninety new ones, for the row and for the cookie
    let renewed = at(60);
    assert!(renewed.json()["user"].is_object());
    assert_eq!(renewed.set_cookies(), vec![format!("{cookie}; Max-Age=7776000; Path=/; Secure; SameSite=Lax; HttpOnly").as_str()]);
    assert_eq!(w.db.rows("SELECT expires_at FROM sessions")[0].int("expires_at"), NOW + 150 * DAY);
    assert!(at(140).json()["user"].is_object());
    // left alone for more than ninety days: gone, and the cookie is taken away
    let gone = at(140 + 91);
    assert_eq!(gone.json()["user"], json!(null));
    assert_eq!(gone.set_cookies(), vec!["ks_session=; Max-Age=0; Path=/; Secure; SameSite=Lax; HttpOnly"]);
    // a cookie that never was a session
    let never = w.get("/api/me", "ks_session=nope");
    assert_eq!(never.json()["user"], json!(null));
    assert_eq!(never.cookie("ks_session").as_deref(), Some(""));
    // a new login clears out the sessions that ran out
    w.login_at("b", NOW + 400 * DAY);
    assert_eq!(w.db.count("sessions"), 1);
}

#[test]
fn logout_ends_the_session() {
    let w = World::new();
    let a = w.login("a");
    let other = w.login("a");
    let out = w.send("POST", "/auth/logout", &a, json!({}));
    assert_eq!(out.json(), json!({ "ok": true }));
    assert_eq!(out.set_cookies(), vec!["ks_session=; Max-Age=0; Path=/; Secure; SameSite=Lax; HttpOnly"]);
    assert_eq!(w.get("/api/me", &a).json()["user"], json!(null));
    // the other browser is still logged in
    assert!(w.get("/api/me", &other).json()["user"].is_object());
    // logging out twice, or without a session, is fine
    assert_eq!(w.send("POST", "/auth/logout", &a, json!({})).status(), 200);
    assert_eq!(w.call("POST", "/auth/logout", Opt::default()).status(), 200);
}

/// Fills an account with one of everything.
fn fill(w: &World, sub: &str, session: &str) -> String {
    let cookie = w.login(sub);
    let id = w.user_id(sub);
    w.stripe_session(session, &id, json!({}));
    assert_eq!(w.webhook(&completed(&format!("evt_{session}"), session)).json(), json!({ "ok": true }));
    let run = json!({ "mode": "classic", "variant": "", "layout": "qwerty", "durationMs": 1000, "score": 1, "wpm": 1, "accuracy": 1, "level": 1, "chars": 1, "keys": { "a": [1, 0, 100] } });
    assert_eq!(w.send("POST", "/api/runs", &cookie, run).status(), 200);
    assert_eq!(w.send("POST", "/api/packs", &cookie, json!({ "name": "n", "kind": "text", "content": "c" })).status(), 200);
    assert_eq!(w.send("POST", "/api/daily", &cookie, json!({ "day": "2026-12-15", "score": 1, "wpm": 1, "accuracy": 1 })).status(), 200);
    assert_eq!(w.send("POST", "/api/nick", &cookie, json!({ "nick": format!("nick-{sub}") })).status(), 200);
    let top =
        json!({ "mode": "words", "variant": "en", "layout": "qwerty", "durationMs": 60_000, "score": 100, "wpm": 20, "accuracy": 1, "level": 1, "chars": 100 });
    assert_eq!(w.send("POST", "/api/top", &cookie, json!({ "run": top })).json()["board"], "words:en");
    cookie
}

const USER_TABLES: [&str; 8] = ["users", "sessions", "runs", "key_stats", "packs", "daily", "players", "tops"];

#[test]
fn deleting_the_account_removes_everything_but_the_bookkeeping() {
    let w = World::new();
    let a = fill(&w, "a", "cs_test_aaaaaaaaaaaa");
    let b = fill(&w, "b", "cs_test_bbbbbbbbbbbb");
    let (id_a, id_b) = (w.user_id("a"), w.user_id("b"));
    for t in USER_TABLES {
        assert_eq!(w.db.count(t), 2, "{t}");
    }
    assert_eq!(w.call("DELETE", "/api/me", Opt::default()).error(), (401, "login_required".into()));

    let del = w.call("DELETE", "/api/me", Opt { cookie: Some(a.clone()), ..Opt::default() });
    assert_eq!(del.json(), json!({ "ok": true }));
    assert_eq!(del.set_cookies(), vec!["ks_session=; Max-Age=0; Path=/; Secure; SameSite=Lax; HttpOnly"]);
    assert_eq!(w.get("/api/me", &a).json()["user"], json!(null));
    // nothing of A is left, and all of B is
    for t in USER_TABLES {
        let col = match t {
            "users" | "players" => "id",
            "tops" => "player",
            _ => "user_id",
        };
        assert_eq!(w.db.rows(&format!("SELECT {col} AS u FROM {t}")).iter().map(|r| r.text("u")).collect::<Vec<_>>(), vec![id_b.clone()], "{t}");
    }
    assert!(w.has_plus(&b));
    // what was paid is kept, tied to nobody
    let purchases = w.db.rows("SELECT id, user_id, payment_intent, amount, currency, status FROM purchases ORDER BY id");
    assert_eq!(purchases.len(), 2);
    assert_eq!(
        (purchases[0].text("id"), purchases[0].opt_text("user_id"), purchases[0].int("amount"), purchases[0].text("status")),
        ("cs_test_aaaaaaaaaaaa".into(), None, 4900, "paid".into())
    );
    assert_eq!(purchases[1].opt_text("user_id"), Some(id_b));
    assert!(!format!("{:?}", w.db.rows("SELECT * FROM purchases")).contains(&id_a));

    // the same person logs in again: a new account, with nothing, and the old session id cannot give it Plus
    let again = w.login("a");
    assert_ne!(w.user_id("a"), id_a);
    assert!(!w.has_plus(&again));
    assert_eq!(w.get("/api/plus/confirm?session=cs_test_aaaaaaaaaaaa", &again).json(), json!({ "plus": false }));
    // a refund of the deleted account's payment marks the row and touches nobody
    assert_eq!(w.webhook(&refunded("evt_r", "cs_test_aaaaaaaaaaaa", &id_a, true)).json(), json!({ "ok": true }));
    assert_eq!(w.db.rows("SELECT status FROM purchases ORDER BY id")[0].text("status"), "refunded");
    assert!(w.has_plus(&b));
}

#[test]
fn the_providers_deletion_event_removes_the_account() {
    let w = World::new();
    let gone = fill(&w, "gone", "cs_test_gggggggggggg");
    let stays = fill(&w, "stays", "cs_test_ssssssssssss");
    let post = |raw: String| {
        w.call(
            "POST",
            "/auth/hendelser",
            Opt { raw: Some(raw.into_bytes()), no_origin: true, headers: vec![("content-type", "application/secevent+jwt".into())], ..Opt::default() },
        )
    };
    let purge = |sub: &str, aud: &str| json!({ "iss": ISSUER, "aud": aud, "iat": NOW / 1000, "jti": "j1", "events": { keysmash_core::oidc::PURGED: { "subject": { "format": "iss_sub", "iss": ISSUER, "sub": sub } } } });

    // not for us, not signed by the provider, not a token, about another issuer's subject: nothing happens
    let bad = post(sign(&purge("gone", "someone-else")));
    assert_eq!((bad.status(), bad.json()), (400, json!({ "err": "invalid_request" })));
    assert_eq!(post(sign_other(&purge("gone", "keysmash"))).status(), 400);
    assert_eq!(post("not.a.token".into()).status(), 400);
    assert_eq!(post(sign_header(&json!({ "alg": "none" }), &purge("gone", "keysmash"))).status(), 400);
    let mut foreign = purge("gone", "keysmash");
    foreign["events"][keysmash_core::oidc::PURGED]["subject"]["iss"] = json!("https://evil.example");
    assert_eq!(post(sign(&foreign)).status(), 400);
    assert_eq!(post("x".repeat(20_001)).status(), 413);
    assert_eq!(w.db.count("users"), 2);

    let done = post(sign(&purge("gone", "keysmash")));
    assert_eq!((done.status(), done.0.body.as_str()), (202, ""));
    for t in USER_TABLES {
        assert_eq!(w.db.count(t), 1, "{t}");
    }
    assert_eq!(w.db.rows("SELECT sub FROM users")[0].text("sub"), "stays");
    assert_eq!(w.db.rows("SELECT COUNT(*) AS n FROM purchases WHERE user_id IS NULL")[0].int("n"), 1);
    assert_eq!(w.get("/api/me", &gone).json()["user"], json!(null));
    assert!(w.has_plus(&stays));
    // again, for someone we never had, or an event of another kind: still 202
    assert_eq!(post(sign(&purge("gone", "keysmash"))).status(), 202);
    assert_eq!(post(sign(&purge("never-seen", "keysmash"))).status(), 202);
    assert_eq!(
        post(sign(&json!({ "iss": ISSUER, "aud": "keysmash", "jti": "j2", "events": { "https://schemas.openid.net/secevent/risc/event-type/other": {} } })))
            .status(),
        202
    );
    assert_eq!(w.db.count("users"), 1);
}
