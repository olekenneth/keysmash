use keysmash_core::top::{NEW_PLAYERS_PER_HOUR, board_of, clean_nick};
use serde_json::{Value, json};

use crate::common::*;

const KEY_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaa";
const KEY_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbb";

/// A typing test of a minute that holds together: the score is speed times precision times ten.
fn sprint(wpm: f64) -> Value {
    json!({ "mode": "sprint", "variant": "en:60", "layout": "qwerty", "durationMs": 60_000, "score": (wpm * 9.5).round(), "wpm": wpm, "accuracy": 0.95, "level": 0, "chars": (wpm * 5.0).round() })
}

fn with(mut run: Value, extra: Value) -> Value {
    run.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap());
    run
}

fn anon(w: &World, path: &str, body: Value) -> Res {
    w.call("POST", path, Opt { body: Some(body), ..Opt::default() })
}

fn nicks(list: &Value) -> Vec<&str> {
    list["rows"].as_array().unwrap().iter().map(|r| r["nick"].as_str().unwrap()).collect()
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
fn anybody_with_a_nickname_is_on_the_list_and_plus_is_marked() {
    let w = World::new();
    // nothing without a nickname: not for a browser, not for an account
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_A, "run": sprint(50.0) })).error(), (409, "no_nick".into()));
    let free = w.login("free");
    assert_eq!(w.send("POST", "/api/top", &free, json!({ "run": sprint(50.0) })).error(), (409, "no_nick".into()));
    assert_eq!(w.db.count("tops"), 0);

    assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": " Anna " })).json(), json!({ "nick": "Anna" }));
    assert_eq!(w.send("POST", "/api/nick", &free, json!({ "nick": "Fred" })).json(), json!({ "nick": "Fred" }));
    assert_eq!(w.get("/api/me", &free).json()["user"]["nick"], "Fred");
    let plus = w.plus_user("plus");
    w.send("POST", "/api/nick", &plus, json!({ "nick": "Paula" }));

    let first = anon(&w, "/api/top", json!({ "key": KEY_A, "run": sprint(50.0) }));
    assert_eq!(first.json(), json!({ "board": "sprint:en:60", "best": true, "score": 475, "rank": 1, "total": 1 }));
    assert_eq!(w.send_at("POST", "/api/top", &free, json!({ "run": sprint(70.0) }), NOW + 1).json()["rank"], 1);
    // the same score later is behind the one that came first
    assert_eq!(w.send_at("POST", "/api/top", &plus, json!({ "run": sprint(50.0) }), NOW + 2).json()["rank"], 3);

    let list = w.call("GET", "/api/top?board=sprint:en:60&nick=paula", Opt { no_origin: true, ..Opt::default() }).json();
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
        })
    );
    // nothing about who a player is: no ids, no keys
    assert!(!list.to_string().contains("u_") && !list.to_string().contains("a_"));

    // only a better result moves a player
    let worse = anon(&w, "/api/top", json!({ "key": KEY_A, "run": sprint(40.0) })).json();
    assert_eq!((worse["best"].as_bool(), worse["score"].as_i64(), worse["rank"].as_i64()), (Some(false), Some(475), Some(2)));
    // nor does a better one that comes sooner than a run takes
    let soon = w.call("POST", "/api/top", Opt { body: Some(json!({ "key": KEY_A, "run": sprint(90.0) })), at: Some(NOW + 9_000), ..Opt::default() }).json();
    assert_eq!((soon["best"].as_bool(), soon["score"].as_i64()), (Some(false), Some(475)));
    let better = w.call("POST", "/api/top", Opt { body: Some(json!({ "key": KEY_A, "run": sprint(90.0) })), at: Some(NOW + MIN), ..Opt::default() }).json();
    assert_eq!((better["best"].as_bool(), better["score"].as_i64(), better["rank"].as_i64()), (Some(true), Some(855), Some(1)));
    assert_eq!(w.db.count("tops"), 3);

    // other lists are other lists; one that does not exist is refused
    let empty = w.call("GET", "/api/top?board=words:nb", Opt::default()).json();
    assert_eq!(empty, json!({ "board": "words:nb", "rows": [], "total": 0, "me": null }));
    for bad in ["/api/top", "/api/top?board=pack:text:x", "/api/top?board=sprint:en:61", "/api/top?board=words"] {
        assert_eq!(w.call("GET", bad, Opt::default()).error(), (400, "bad_board".into()), "{bad}");
    }
    // Plus that was paid back takes the mark away, not the result
    w.db.0.execute("UPDATE users SET plus_since = NULL", []).unwrap();
    let list = w.call("GET", "/api/top?board=sprint:en:60", Opt::default()).json();
    assert_eq!(list["rows"][2], json!({ "rank": 3, "nick": "Paula", "plus": false, "score": 475, "wpm": 50.0, "accuracy": 0.95 }));
}

#[test]
fn what_cannot_have_been_played_is_kept_off_the_lists() {
    let w = World::new();
    anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": "Anna" }));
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
        let out = anon(&w, "/api/top", json!({ "key": KEY_A, "run": run }));
        assert_eq!(out.json(), json!({ "board": null }), "{run}");
    }
    assert_eq!(w.db.count("tops"), 0);
    // answered without asking who the player is
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_B, "run": sprint(400.0) })).json(), json!({ "board": null }));
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_B, "run": sprint(40.0) })).error(), (409, "no_nick".into()));
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_A, "run": rain })).json()["board"], "words:en");
    // a body that is no game at all is refused
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_A })).error(), (400, "bad_run".into()));
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_A, "run": { "mode": "sprint" } })).error(), (400, "bad_run".into()));
    // and it must come from the site
    let elsewhere =
        w.call("POST", "/api/top", Opt { body: Some(json!({ "key": KEY_A, "run": sprint(50.0) })), origin: Some("https://evil.example"), ..Opt::default() });
    assert_eq!(elsewhere.error(), (403, "bad_origin".into()));
}

#[test]
fn the_first_result_of_a_days_challenge_stands_and_old_days_are_removed() {
    let w = World::new();
    anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": "Anna" }));
    let day = |d: &str, wpm: f64| with(sprint(wpm), json!({ "mode": "daily", "variant": d }));
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_A, "run": day("2026-12-15", 50.0) })).json()["best"], true);
    let again = anon(&w, "/api/top", json!({ "key": KEY_A, "run": day("2026-12-15", 90.0) })).json();
    assert_eq!((again["best"].as_bool(), again["score"].as_i64()), (Some(false), Some(475)));
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_A, "run": day("2026-12-14", 60.0) })).json()["board"], "daily:2026-12-14");
    assert_eq!(w.db.count("tops"), 2);
    // a week on, the next result takes the old days with it; the other lists stay
    anon(&w, "/api/top", json!({ "key": KEY_A, "run": sprint(50.0) }));
    let later = NOW + 8 * DAY;
    let out = w.call("POST", "/api/top", Opt { body: Some(json!({ "key": KEY_A, "run": day("2026-12-23", 50.0) })), at: Some(later), ..Opt::default() });
    assert_eq!(out.json()["board"], "daily:2026-12-23");
    let boards: Vec<String> = w.db.rows("SELECT board FROM tops ORDER BY board").iter().map(|r| r.text("board")).collect();
    assert_eq!(boards, vec!["daily:2026-12-23", "sprint:en:60"]);
}

#[test]
fn a_nickname_has_one_holder_and_can_be_changed_or_taken_away() {
    let w = World::new();
    assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": "Anna" })).status(), 200);
    assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_B, "nick": "ANNA" })).error(), (409, "nick_taken".into()));
    let user = w.login("u");
    assert_eq!(w.send("POST", "/api/nick", &user, json!({ "nick": "anna" })).error(), (409, "nick_taken".into()));
    for bad in [json!("ab"), json!("a b c"), json!("<i>x</i>"), json!(7), json!("")] {
        assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_B, "nick": bad })).error(), (400, "bad_nick".into()), "{bad}");
    }
    for bad in [json!({ "nick": "Bob" }), json!({ "key": "short", "nick": "Bob" }), json!({ "key": "not a key, this one!", "nick": "Bob" })] {
        assert_eq!(anon(&w, "/api/nick", bad.clone()).error(), (400, "bad_key".into()), "{bad}");
    }
    // only the hash of the key is stored
    assert!(!w.db.rows("SELECT id FROM players")[0].text("id").contains(KEY_A));

    // the same name again, and another one: the old one is free
    anon(&w, "/api/top", json!({ "key": KEY_A, "run": sprint(50.0) }));
    assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": "anna" })).json(), json!({ "nick": "anna" }));
    assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": "Annabel" })).json(), json!({ "nick": "Annabel" }));
    assert_eq!(nicks(&w.call("GET", "/api/top?board=sprint:en:60", Opt::default()).json()), vec!["Annabel"]);
    assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_B, "nick": "Anna" })).status(), 200);
    assert_eq!(w.db.count("players"), 2);

    // taking it away takes the player off every list
    assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": null })).json(), json!({ "nick": null }));
    assert_eq!((w.db.count("players"), w.db.count("tops")), (1, 0));
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_A, "run": sprint(50.0) })).error(), (409, "no_nick".into()));
}

#[test]
fn an_account_takes_over_the_name_and_results_of_the_browser_it_played_in() {
    let w = World::new();
    anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": "Anna" }));
    anon(&w, "/api/top", json!({ "key": KEY_A, "run": sprint(50.0) }));
    anon(&w, "/api/top", json!({ "key": KEY_A, "run": with(sprint(40.0), json!({ "variant": "nb:60" })) }));
    let user = w.plus_user("u");
    // an account without a nickname still plays as the browser
    assert_eq!(w.send_at("POST", "/api/top", &user, json!({ "key": KEY_A, "run": sprint(60.0) }), NOW + MIN).json()["score"], 570);
    assert_eq!(w.send("POST", "/api/nick", &user, json!({ "key": KEY_A, "nick": "Anna" })).json(), json!({ "nick": "Anna" }));
    let id = w.user_id("u");
    let players: Vec<String> = w.db.rows("SELECT id FROM players").iter().map(|r| r.text("id")).collect();
    assert_eq!(players, vec![id.clone()]);
    assert_eq!(w.db.rows("SELECT DISTINCT player FROM tops").iter().map(|r| r.text("player")).collect::<Vec<_>>(), vec![id]);
    let list = w.call("GET", "/api/top?board=sprint:en:60", Opt::default()).json();
    assert_eq!(list["rows"], json!([{ "rank": 1, "nick": "Anna", "plus": true, "score": 570, "wpm": 60.0, "accuracy": 0.95 }]));
    // the key is nobody now
    assert_eq!(anon(&w, "/api/top", json!({ "key": KEY_A, "run": sprint(99.0) })).error(), (409, "no_nick".into()));

    // deleting the account takes the name and the results with it
    assert_eq!(w.call("DELETE", "/api/me", Opt { cookie: Some(user), ..Opt::default() }).status(), 200);
    assert_eq!((w.db.count("players"), w.db.count("tops")), (0, 0));
}

#[test]
fn new_players_without_an_account_are_held_to_a_number_an_hour() {
    let w = World::new();
    w.db.0
        .execute(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) INSERT INTO players (id, nick, nick_key, created_at) SELECT 'a_' || i, 'n' || i, 'n' || i, ?2 FROM n",
            rusqlite::params![NEW_PLAYERS_PER_HOUR, NOW - 30 * MIN],
        )
        .unwrap();
    assert_eq!(anon(&w, "/api/nick", json!({ "key": KEY_A, "nick": "Anna" })).error(), (429, "rate_limited".into()));
    // an account is somebody, and is let in; so is everybody an hour later
    let user = w.login("u");
    assert_eq!(w.send("POST", "/api/nick", &user, json!({ "nick": "Ulla" })).status(), 200);
    let later = w.call("POST", "/api/nick", Opt { body: Some(json!({ "key": KEY_A, "nick": "Anna" })), at: Some(NOW + 31 * MIN), ..Opt::default() });
    assert_eq!(later.status(), 200);
}
