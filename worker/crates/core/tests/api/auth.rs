use keysmash_core::return_path;
use serde_json::json;

use crate::common::*;

fn claims(extra: serde_json::Value) -> serde_json::Value {
    let mut c = json!({ "iss": ISSUER, "aud": "keysmash", "sub": "x", "exp": NOW / 1000 + 600 });
    c.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap());
    c
}

#[test]
fn login_goes_to_the_provider_with_pkce_and_comes_back_with_a_session() {
    let w = World::new();
    let (start, q) = w.start_login("/auth/login?return=%2Fstats", NOW);
    assert!(start.header("location").unwrap().starts_with(&format!("{ISSUER}/authorize?")));
    for (k, v) in [
        ("client_id", "keysmash"),
        ("redirect_uri", "https://keysmash.no/auth/callback"),
        ("response_type", "code"),
        ("scope", "openid"),
        ("code_challenge_method", "S256"),
    ] {
        assert_eq!(q[k], v, "{k}");
    }
    assert!(q["state"].len() >= 20 && q["nonce"].len() >= 20 && q["code_challenge"].len() == 43);
    let cookie = start.set_cookies()[0].to_string();
    assert!(cookie.starts_with("ks_oidc=") && cookie.ends_with("; Max-Age=600; Path=/auth; Secure; SameSite=Lax; HttpOnly"), "{cookie}");
    // neither the verifier nor anything else of the state is in the address
    assert!(!start.header("location").unwrap().contains("verifier"));

    // back from the provider: the token endpoint (common.rs) checks the client's secret, the redirect and the PKCE verifier
    let back = w.callback(&format!("code=abc&state={}", q["state"]), &format!("ks_oidc={}", start.cookie("ks_oidc").unwrap()), NOW);
    assert_eq!(back.status(), 302);
    assert_eq!(back.header("location"), Some("https://keysmash.no/stats"));
    assert_eq!(back.cookie("ks_oidc").as_deref(), Some(""));
    let session = back.set_cookies().into_iter().find(|c| c.starts_with("ks_session=")).unwrap().to_string();
    assert!(session.ends_with("; Max-Age=7776000; Path=/; Secure; SameSite=Lax; HttpOnly"), "{session}");

    // the same person again is the same user, and the token is stored only as a hash
    let cookie = w.login("sub-1");
    assert_eq!(w.db.count("users"), 1);
    assert_eq!(w.db.count("sessions"), 2);
    let token = cookie.strip_prefix("ks_session=").unwrap();
    assert!(w.db.rows("SELECT token_hash FROM sessions").iter().all(|r| r.text("token_hash") != token && r.text("token_hash").len() == 64));
    // somebody else is somebody else
    w.login("sub-2");
    assert_eq!(w.db.count("users"), 2);
}

#[test]
fn a_login_that_does_not_hold_gives_no_session() {
    let w = World::new();
    let (start, q) = w.start_login("/auth/login?return=%2Fstats", NOW);
    let oidc = format!("ks_oidc={}", start.cookie("ks_oidc").unwrap());
    let good = format!("code=abc&state={}", q["state"]);
    let failed = |res: Res, what: &str| {
        assert_eq!(res.status(), 302, "{what}");
        assert_eq!(res.header("location"), Some("https://keysmash.no/?login=failed"), "{what}");
        assert_eq!(res.cookie("ks_session"), None, "{what}");
    };
    failed(w.callback("code=abc&state=nope", &oidc, NOW), "another state");
    failed(w.callback("code=abc", &oidc, NOW), "no state");
    failed(w.callback(&good, "", NOW), "no cookie");
    failed(w.callback(&good, "ks_oidc=forged.00", NOW), "a forged cookie");
    // the state of the cookie, signed with another secret
    let forged =
        keysmash_core::oidc::seal_login(&keysmash_core::oidc::open_login(start.cookie("ks_oidc").as_deref(), "session-secret", NOW).unwrap(), "another-secret");
    failed(w.callback(&good, &format!("ks_oidc={forged}"), NOW), "a cookie sealed by someone else");
    failed(w.callback(&good, &oidc, NOW + 11 * MIN), "too late");
    failed(w.callback(&format!("{good}&iss=https%3A%2F%2Fevil.example"), &oidc, NOW), "another issuer answers");
    failed(w.callback(&format!("error=access_denied&state={}", q["state"]), &oidc, NOW), "no code");

    let token = |t: String| *w.net.token.borrow_mut() = Some(t);
    let nonce = q["nonce"].clone();
    token(sign(&claims(json!({ "nonce": "not-the-one" }))));
    failed(w.callback(&good, &oidc, NOW), "another nonce");
    token(sign(&claims(json!({}))));
    failed(w.callback(&good, &oidc, NOW), "no nonce");
    token(sign_other(&claims(json!({ "nonce": nonce }))));
    failed(w.callback(&good, &oidc, NOW), "another signer");
    token(sign(&claims(json!({ "nonce": nonce, "aud": "someone-else" }))));
    failed(w.callback(&good, &oidc, NOW), "another audience");
    token(sign(&claims(json!({ "nonce": nonce, "aud": ["keysmash", "someone-else"] }))));
    failed(w.callback(&good, &oidc, NOW), "two audiences");
    token(sign(&claims(json!({ "nonce": nonce, "iss": "https://evil.example" }))));
    failed(w.callback(&good, &oidc, NOW), "a token from another issuer");
    token(sign(&claims(json!({ "nonce": nonce, "exp": NOW / 1000 - 600 }))));
    failed(w.callback(&good, &oidc, NOW), "expired");
    token(sign(&claims(json!({ "nonce": nonce, "sub": "" }))));
    failed(w.callback(&good, &oidc, NOW), "no subject");
    for alg in ["none", "HS256", "RS512"] {
        token(sign_header(&json!({ "alg": alg, "kid": "k1" }), &claims(json!({ "nonce": nonce }))));
        failed(w.callback(&good, &oidc, NOW), alg);
    }
    // a signature cut off, and a payload changed after signing
    let real = sign(&claims(json!({ "nonce": nonce })));
    token(real[..real.len() - 8].to_string());
    failed(w.callback(&good, &oidc, NOW), "a cut signature");
    let parts: Vec<&str> = real.split('.').collect();
    let other = sign(&claims(json!({ "nonce": nonce, "sub": "someone-else" })));
    token(format!("{}.{}.{}", parts[0], other.split('.').nth(1).unwrap(), parts[2]));
    failed(w.callback(&good, &oidc, NOW), "a changed payload");
    token("not-a-token".into());
    failed(w.callback(&good, &oidc, NOW), "not a token");
    assert_eq!(w.db.count("users"), 0);
    assert_eq!(w.db.count("sessions"), 0);

    // and the real one still works after all that
    token(real);
    assert_eq!(w.callback(&good, &oidc, NOW).header("location"), Some("https://keysmash.no/stats"));
}

#[test]
fn the_providers_keys_are_kept_and_fetched_again_once_for_a_key_that_is_not_there() {
    let w = World::new();
    w.login("a");
    w.login("b");
    assert_eq!(w.net.jwks_fetches.get(), 1, "kept between logins");
    w.login_at("c", NOW + 11 * MIN);
    assert_eq!(w.net.jwks_fetches.get(), 2, "ten minutes");
    // a token that names a key the provider does not publish: one more look, then refused
    let (start, q) = w.start_login("/auth/login", NOW + 12 * MIN);
    *w.net.token.borrow_mut() = Some(sign_header(
        &json!({ "alg": "RS256", "kid": "k2" }),
        &json!({ "iss": ISSUER, "aud": "keysmash", "sub": "x", "exp": NOW / 1000 + 6000, "nonce": q["nonce"] }),
    ));
    let back = w.callback(&format!("code=abc&state={}", q["state"]), &format!("ks_oidc={}", start.cookie("ks_oidc").unwrap()), NOW + 12 * MIN);
    assert_eq!(back.header("location"), Some("https://keysmash.no/?login=failed"));
    assert_eq!(w.net.jwks_fetches.get(), 3);
    // the provider has rotated to that key: found by the second look
    *w.net.kid.borrow_mut() = "k2".into();
    let (start, q) = w.start_login("/auth/login", NOW + 13 * MIN);
    *w.net.token.borrow_mut() = Some(sign_header(
        &json!({ "alg": "RS256", "kid": "k2" }),
        &json!({ "iss": ISSUER, "aud": "keysmash", "sub": "x", "exp": NOW / 1000 + 6000, "nonce": q["nonce"] }),
    ));
    let back = w.callback(&format!("code=abc&state={}", q["state"]), &format!("ks_oidc={}", start.cookie("ks_oidc").unwrap()), NOW + 13 * MIN);
    assert_eq!(back.header("location"), Some("https://keysmash.no/"));
    assert_eq!(w.net.jwks_fetches.get(), 4);
}

#[test]
fn a_login_returns_only_to_a_path_of_the_site() {
    for good in ["/", "/stats", "/stats?tab=keys#top", "/a/b.html", "/?theme=matrix"] {
        assert_eq!(return_path(Some(good)), good);
    }
    let long = format!("/{}", "a".repeat(600));
    for bad in [
        "",
        "stats",
        "//evil.example",
        "//evil.example/",
        "/\\evil.example",
        "/\\/evil.example",
        "\\/evil.example",
        "https://evil.example/",
        "https://keysmash.no/",
        "http://keysmash.no/",
        "javascript:alert(1)",
        "/\t/evil.example",
        "/\n/evil.example",
        "/a\\b",
        " /stats",
        "/auth/login",
        "/auth/login?return=/",
        "/api/me",
        "/stripe/webhook",
        long.as_str(),
    ] {
        assert_eq!(return_path(Some(bad)), "/", "{bad:?}");
    }
    assert_eq!(return_path(None), "/");

    // and through the whole login: the browser ends on the site whatever was asked for
    let w = World::new();
    for (asked, lands) in [("%2F%2Fevil.example", "/"), ("https%3A%2F%2Fevil.example%2F", "/"), ("%2F%5Cevil.example", "/"), ("%2Fstats", "/stats")] {
        let (start, q) = w.start_login(&format!("/auth/login?return={asked}"), NOW);
        let back = w.callback(&format!("code=abc&state={}", q["state"]), &format!("ks_oidc={}", start.cookie("ks_oidc").unwrap()), NOW);
        assert_eq!(back.header("location"), Some(format!("{SITE}{lands}").as_str()), "{asked}");
    }
}

#[test]
fn the_login_refuses_to_run_without_its_secrets() {
    let mut w = World::new();
    w.cfg.session_secret = String::new();
    let res = w.call("GET", "/auth/login", Opt { no_origin: true, ..Opt::default() });
    assert_eq!(res.error(), (500, "internal".into()));
    assert!(res.0.log.is_some());
}

#[test]
fn what_changes_something_must_come_from_the_site() {
    let w = World::new();
    let cookie = w.plus_user("a");
    let c = || Some(cookie.clone());
    let run = json!({ "mode": "classic", "variant": "", "layout": "qwerty", "durationMs": 1000, "score": 1, "wpm": 1, "accuracy": 1, "level": 1, "chars": 1 });
    for (method, path) in [
        ("POST", "/api/runs"),
        ("DELETE", "/api/me"),
        ("POST", "/auth/logout"),
        ("POST", "/api/plus/checkout"),
        ("POST", "/api/packs"),
        ("PUT", "/api/packs/p_1"),
        ("DELETE", "/api/packs/p_1"),
        ("POST", "/api/daily"),
    ] {
        let evil = w.call(method, path, Opt { cookie: c(), body: Some(run.clone()), origin: Some("https://evil.example"), ..Opt::default() });
        assert_eq!(evil.error(), (403, "bad_origin".into()), "{method} {path}");
        assert_eq!(evil.header("access-control-allow-origin"), None);
        let none = w.call(method, path, Opt { cookie: c(), body: Some(run.clone()), no_origin: true, ..Opt::default() });
        assert_eq!(none.error(), (403, "bad_origin".into()), "{method} {path}");
        let null = w.call(method, path, Opt { cookie: c(), body: Some(run.clone()), origin: Some("null"), ..Opt::default() });
        assert_eq!(null.error(), (403, "bad_origin".into()), "{method} {path}");
    }
    // nothing was changed by any of that
    assert_eq!(w.db.count("users"), 1);
    assert_eq!(w.db.count("sessions"), 1);
    assert_eq!(w.db.count("runs"), 0);
    // from the site it works
    assert_eq!(w.send("POST", "/api/runs", &cookie, run).status(), 200);
    // reading needs no origin, and neither does coming back from Checkout (a navigation)
    assert_eq!(w.call("GET", "/api/me", Opt { cookie: c(), no_origin: true, ..Opt::default() }).status(), 200);
    assert_eq!(w.call("GET", "/api/plus/confirm?session=cs_test_0123456789", Opt { cookie: c(), no_origin: true, ..Opt::default() }).status(), 200);
    // the servers that call are let in by their own proof, not by an origin: they get past the check and fail on the proof
    assert_eq!(w.call("POST", "/stripe/webhook", Opt { no_origin: true, raw: Some(b"{}".to_vec()), ..Opt::default() }).error(), (400, "bad_signature".into()));
    assert_eq!(w.call("POST", "/auth/hendelser", Opt { no_origin: true, raw: Some(b"x".to_vec()), ..Opt::default() }).status(), 400);

    let pre = w.call("OPTIONS", "/api/runs", Opt::default());
    assert_eq!(pre.status(), 204);
    assert_eq!(pre.header("access-control-allow-origin"), Some(SITE));
    assert_eq!(w.call("OPTIONS", "/api/runs", Opt { origin: Some("https://evil.example"), ..Opt::default() }).status(), 403);
}

#[test]
fn unknown_paths_and_methods_and_bodies_that_are_not_json() {
    let w = World::new();
    let cookie = w.plus_user("a");
    for path in ["/api/unknown", "/api", "/api/", "/auth/other", "/stripe/other", "/api/packs/", "/api/packs/a/b", "/api/packs/a%20b", "/api/me/", "/"] {
        let res = w.get(path, &cookie);
        assert_eq!(res.error(), (404, "not_found".into()), "{path}");
        assert_eq!(res.header("cache-control"), Some("no-store"));
        assert_eq!(w.send("POST", path, &cookie, json!({})).error(), (404, "not_found".into()), "{path}");
    }
    for (method, path) in
        [("PUT", "/api/me"), ("POST", "/api/stats"), ("DELETE", "/api/runs"), ("POST", "/api/packs/p_1"), ("POST", "/api/plus/confirm"), ("PUT", "/api/daily")]
    {
        assert_eq!(w.send(method, path, &cookie, json!({})).error(), (405, "method_not_allowed".into()), "{method} {path}");
    }
    assert_eq!(w.call("GET", "/stripe/webhook", Opt::default()).status(), 405);
    assert_eq!(w.call("GET", "/auth/hendelser", Opt::default()).status(), 405);
    assert_eq!(w.call("POST", "/auth/login", Opt::default()).status(), 405);

    let text = Opt { cookie: Some(cookie.clone()), raw: Some(b"{}".to_vec()), headers: vec![("content-type", "text/plain".into())], ..Opt::default() };
    assert_eq!(w.call("POST", "/api/runs", text).error(), (415, "json_required".into()));
    let json_type = vec![("content-type", "application/json; charset=utf-8".to_string())];
    for raw in ["", "[]", "{", "\"x\"", "{\"a\":\"\\ud800\"}"] {
        let o = Opt { cookie: Some(cookie.clone()), raw: Some(raw.as_bytes().to_vec()), headers: json_type.clone(), ..Opt::default() };
        assert_eq!(w.call("POST", "/api/runs", o).error(), (400, "bad_json".into()), "{raw}");
    }
    let big =
        Opt { cookie: Some(cookie.clone()), raw: Some(format!("{{\"x\":\"{}\"}}", "a".repeat(20_000)).into_bytes()), headers: json_type, ..Opt::default() };
    assert_eq!(w.call("POST", "/api/runs", big).error(), (413, "too_large".into()));
}
