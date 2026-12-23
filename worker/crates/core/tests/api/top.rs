use keysmash_core::top::{board_of, clean_nick};
use serde_json::{Value, json};

use crate::common::*;

/// A typing test of a minute that holds together: the score is speed times precision times ten.
fn sprint(wpm: f64) -> Value {
    json!({ "mode": "sprint", "variant": "en:60", "layout": "qwerty", "durationMs": 60_000, "score": (wpm * 9.5).round(), "wpm": wpm, "accuracy": 0.95, "level": 0, "chars": (wpm * 5.0).round() })
}

fn with(mut run: Value, extra: Value) -> Value {
    run.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap());
    run
}

/// A logged-in account with a nickname.
fn player(w: &World, sub: &str, nick: &str) -> String {
    let cookie = w.login(sub);
    assert_eq!(w.send("POST", "/api/nick", &cookie, json!({ "nick": nick })).json(), json!({ "nick": nick }));
    cookie
}

fn top(w: &World, cookie: &str, run: Value) -> Res {
    w.send("POST", "/api/top", cookie, json!({ "run": run }))
}

fn read(w: &World, target: &str) -> Value {
    w.call("GET", target, Opt { no_origin: true, ..Opt::default() }).json()
}

#[test]
fn only_the_games_everybody_plays_alike_have_a_list() {
    for (mode, variant) in [("keys", "qwerty-no"), ("words", "nb"), ("code", "rust"), ("sprint", "nb:120"), ("codesprint", "go:15"), ("daily", "2026-12-15")] {
        assert_eq!(board_of(mode, variant).map(|b| b.key), Some(format!("{mode}:{variant}")), "{mode} {variant}");
    }
    for (mode, variant) in [
        ("words", "en:zen"),
        ("weak", "qwerty"),
        ("pack", "text:My secret notes"),
        ("sprint", "en:45"),
        ("sprint", "en:060"),
        ("sprint", "javascript:60"),
        ("codesprint", "en:60"),
        ("daily", "today"),
        ("keys", "en"),
        ("nope", "en"),
    ] {
        assert_eq!(board_of(mode, variant), None, "{mode} {variant}");
    }
}

#[test]
fn a_nickname_is_three_to_sixteen_letters_digits_dashes_and_underscores() {
    for ok in ["abc", "Ole-Kenneth_1", "Blåbærsyltetøy", "1234567890123456"] {
        assert_eq!(clean_nick(&format!(" {ok} ")).as_deref(), Some(ok));
    }
    for bad in ["", "ab", "12345678901234567", "a b c", "<b>x</b>", "a.b.c", "x\u{202e}yz", "a\nbc"] {
        assert_eq!(clean_nick(bad), None, "{bad:?}");
    }
}

#[test]
fn storing_needs_an_account_and_reading_needs_nothing() {
    let w = World::new();
    for (path, body) in [
        ("/api/top", json!({ "run": sprint(50.0) })),
        ("/api/nick", json!({ "nick": "Anna" })),
        ("/api/nick", json!({ "key": "a".repeat(24), "nick": "Anna" })),
    ] {
        assert_eq!(w.call("POST", path, Opt { body: Some(body.clone()), ..Opt::default() }).error(), (401, "login_required".into()), "{path}");
        let stale = Opt { body: Some(body), cookie: Some("ks_session=nope".into()), ..Opt::default() };
        assert_eq!(w.call("POST", path, stale).error(), (401, "login_required".into()), "{path}");
    }
    assert_eq!((w.db.count("players"), w.db.count("tops")), (0, 0));
    assert_eq!(read(&w, "/api/top?board=words:nb"), json!({ "board": "words:nb", "rows": [], "total": 0, "me": null, "would": null }));
    // an account is on no list before it has chosen a nickname; Plus is not needed
    let free = w.login("free");
    assert_eq!(top(&w, &free, sprint(50.0)).error(), (409, "no_nick".into()));
    assert_eq!(w.get("/api/me", &free).json()["user"]["nick"], json!(null));
    w.send("POST", "/api/nick", &free, json!({ "nick": "Fred" }));
    assert_eq!(w.get("/api/me", &free).json()["user"]["nick"], "Fred");
    assert_eq!(top(&w, &free, sprint(50.0)).json(), json!({ "board": "sprint:en:60", "best": true, "score": 475, "rank": 1, "total": 1 }));
    // and it must come from the site
    let elsewhere = w.call(
        "POST",
        "/api/top",
        Opt { body: Some(json!({ "run": sprint(90.0) })), cookie: Some(free), origin: Some("https://evil.example"), ..Opt::default() },
    );
    assert_eq!(elsewhere.error(), (403, "bad_origin".into()));
}

#[test]
fn the_list_is_the_best_of_each_player_and_plus_is_marked() {
    let w = World::new();
    let anna = player(&w, "anna", "Anna");
    let fred = player(&w, "fred", "Fred");
    let paula = player(&w, "paula", "Paula");
    w.give_plus("paula");

    assert_eq!(top(&w, &anna, sprint(50.0)).json()["rank"], 1);
    assert_eq!(w.send_at("POST", "/api/top", &fred, json!({ "run": sprint(70.0) }), NOW + 1).json()["rank"], 1);
    // the same score later is behind the one that came first
    assert_eq!(w.send_at("POST", "/api/top", &paula, json!({ "run": sprint(50.0) }), NOW + 2).json()["rank"], 3);

    let list = read(&w, "/api/top?board=sprint:en:60&nick=paula");
    assert_eq!(
        list,
        json!({
            "board": "sprint:en:60",
            "total": 3,
            "rows": [
                { "rank": 1, "nick": "Fred", "plus": false, "score": 665, "wpm": 70.0, "accuracy": 0.95 },
                { "rank": 2, "nick": "Anna", "plus": false, "score": 475, "wpm": 50.0, "accuracy": 0.95 },
                { "rank": 3, "nick": "Paula", "plus": true, "score": 475, "wpm": 50.0, "accuracy": 0.95 },
            ],
            "me": { "rank": 3, "nick": "Paula", "plus": true, "score": 475, "wpm": 50.0, "accuracy": 0.95 },
            "would": null,
        })
    );
    // nothing about who a player is
    assert!(!list.to_string().contains("u_"));

    // where a result would stand, for somebody who has not stored it: behind those who have that score already
    for (score, would) in [(9999, 1), (665, 2), (500, 2), (475, 4), (0, 4)] {
        assert_eq!(read(&w, &format!("/api/top?board=sprint:en:60&score={score}"))["would"], would, "{score}");
    }
    for bad in ["-1", "abc", "99999999999", "1.5"] {
        assert_eq!(read(&w, &format!("/api/top?board=sprint:en:60&score={bad}"))["would"], json!(null), "{bad}");
    }
    assert_eq!(w.db.count("tops"), 3);

    // only a better result moves a player, and not sooner than a run takes
    let worse = top(&w, &anna, sprint(40.0)).json();
    assert_eq!((worse["best"].as_bool(), worse["score"].as_i64(), worse["rank"].as_i64()), (Some(false), Some(475), Some(2)));
    let soon = w.send_at("POST", "/api/top", &anna, json!({ "run": sprint(90.0) }), NOW + 9_000).json();
    assert_eq!((soon["best"].as_bool(), soon["score"].as_i64()), (Some(false), Some(475)));
    let better = w.send_at("POST", "/api/top", &anna, json!({ "run": sprint(90.0) }), NOW + MIN).json();
    assert_eq!((better["best"].as_bool(), better["score"].as_i64(), better["rank"].as_i64()), (Some(true), Some(855), Some(1)));
    assert_eq!(w.db.count("tops"), 3);

    // a list that does not exist is refused
    for bad in ["/api/top", "/api/top?board=pack:text:x", "/api/top?board=sprint:en:61", "/api/top?board=words"] {
        assert_eq!(w.call("GET", bad, Opt::default()).error(), (400, "bad_board".into()), "{bad}");
    }
    // Plus that was paid back takes the mark away, not the result
    w.db.0.execute("UPDATE users SET plus_since = NULL", []).unwrap();
    assert_eq!(
        read(&w, "/api/top?board=sprint:en:60")["rows"][2],
        json!({ "rank": 3, "nick": "Paula", "plus": false, "score": 475, "wpm": 50.0, "accuracy": 0.95 })
    );
}

#[test]
fn what_cannot_have_been_played_is_kept_off_the_lists() {
    let w = World::new();
    let anna = player(&w, "anna", "Anna");
    let rain = json!({ "mode": "words", "variant": "en", "layout": "qwerty", "durationMs": 120_000, "score": 9000, "wpm": 45.0, "accuracy": 0.9, "level": 6, "chars": 450 });
    let off = [
        with(sprint(50.0), json!({ "score": 5000 })),
        with(sprint(50.0), json!({ "durationMs": 30_000 })),
        with(sprint(50.0), json!({ "chars": 900 })),
        sprint(400.0),
        with(sprint(50.0), json!({ "chars": 0 })),
        with(sprint(50.0), json!({ "variant": "en:45" })),
        with(sprint(50.0), json!({ "mode": "pack", "variant": "text:My notes" })),
        with(rain.clone(), json!({ "variant": "en:zen" })),
        with(rain.clone(), json!({ "mode": "weak", "variant": "qwerty" })),
        with(rain.clone(), json!({ "score": 500_000 })),
        with(rain.clone(), json!({ "chars": 20_000, "score": 500_000 })),
        // a day's challenge is for today and yesterday
        with(sprint(50.0), json!({ "mode": "daily", "variant": "2026-12-13" })),
        with(sprint(50.0), json!({ "mode": "daily", "variant": "2026-12-16" })),
    ];
    for run in off {
        assert_eq!(top(&w, &anna, run.clone()).json(), json!({ "board": null }), "{run}");
    }
    assert_eq!(w.db.count("tops"), 0);
    assert_eq!(top(&w, &anna, rain).json()["board"], "words:en");
    // a body that is no game at all is refused
    assert_eq!(w.send("POST", "/api/top", &anna, json!({})).error(), (400, "bad_run".into()));
    assert_eq!(top(&w, &anna, json!({ "mode": "sprint" })).error(), (400, "bad_run".into()));
}

#[test]
fn the_best_result_of_a_days_challenge_stands_and_old_days_are_removed() {
    let w = World::new();
    let anna = player(&w, "anna", "Anna");
    let day = |d: &str, wpm: f64| with(sprint(wpm), json!({ "mode": "daily", "variant": d }));
    assert_eq!(top(&w, &anna, day("2026-12-15", 50.0)).json()["best"], true);
    let again = w.send_at("POST", "/api/top", &anna, json!({ "run": day("2026-12-15", 90.0) }), NOW + MIN).json();
    assert_eq!(again["best"], true);
    assert!(again["score"].as_i64().unwrap() > 475, "{again}");
    let worse = w.send_at("POST", "/api/top", &anna, json!({ "run": day("2026-12-15", 40.0) }), NOW + 2 * MIN).json();
    assert_eq!((worse["best"].as_bool(), worse["score"].as_i64()), (Some(false), again["score"].as_i64()));
    assert_eq!(top(&w, &anna, day("2026-12-14", 60.0)).json()["board"], "daily:2026-12-14");
    assert_eq!(w.db.count("tops"), 2);
    // a week on, the next result takes the old days with it; the other lists stay
    top(&w, &anna, sprint(50.0));
    let later = w.send_at("POST", "/api/top", &anna, json!({ "run": day("2026-12-23", 50.0) }), NOW + 8 * DAY);
    assert_eq!(later.json()["board"], "daily:2026-12-23");
    let boards: Vec<String> = w.db.rows("SELECT board FROM tops ORDER BY board").iter().map(|r| r.text("board")).collect();
    assert_eq!(boards, vec!["daily:2026-12-23", "sprint:en:60"]);
}

#[test]
fn a_nickname_has_one_holder_and_can_be_changed_or_taken_away() {
    let w = World::new();
    let anna = player(&w, "anna", "Anna");
    let bo = w.login("bo");
    assert_eq!(w.send("POST", "/api/nick", &bo, json!({ "nick": "ANNA" })).error(), (409, "nick_taken".into()));
    for bad in [json!("ab"), json!("a b c"), json!("<i>x</i>"), json!(7), json!("")] {
        assert_eq!(w.send("POST", "/api/nick", &bo, json!({ "nick": bad })).error(), (400, "bad_nick".into()), "{bad}");
    }
    assert_eq!(w.db.count("players"), 1);

    // the same name again, and another one: the old one is free
    top(&w, &anna, sprint(50.0));
    assert_eq!(w.send("POST", "/api/nick", &anna, json!({ "nick": "anna" })).json(), json!({ "nick": "anna" }));
    assert_eq!(w.send("POST", "/api/nick", &anna, json!({ "nick": "Annabel" })).json(), json!({ "nick": "Annabel" }));
    assert_eq!(read(&w, "/api/top?board=sprint:en:60")["rows"][0]["nick"], "Annabel");
    assert_eq!(w.send("POST", "/api/nick", &bo, json!({ "nick": "Anna" })).status(), 200);
    assert_eq!(w.db.count("players"), 2);

    // taking it away takes the player off every list
    assert_eq!(w.send("POST", "/api/nick", &anna, json!({ "nick": null })).json(), json!({ "nick": null }));
    assert_eq!((w.db.count("players"), w.db.count("tops")), (1, 0));
    assert_eq!(top(&w, &anna, sprint(50.0)).error(), (409, "no_nick".into()));
    // and so does deleting the account
    top(&w, &bo, sprint(50.0));
    assert_eq!(w.call("DELETE", "/api/me", Opt { cookie: Some(bo), ..Opt::default() }).status(), 200);
    assert_eq!((w.db.count("players"), w.db.count("tops")), (0, 0));
}
