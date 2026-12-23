use keysmash_core::data::{daily_seed, streaks};
use serde_json::{Value, json};

use crate::common::*;

fn run(extra: Value) -> Value {
    let mut r = json!({ "mode": "words", "variant": "en", "layout": "qwerty", "durationMs": 60_000, "score": 1200, "wpm": 52.5, "accuracy": 0.97, "level": 4, "chars": 260, "at": NOW, "keys": { "a": [10, 1, 1500], "b": [5, 0, 900] } });
    r.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap());
    r
}

#[test]
fn the_data_of_plus_needs_a_login_and_plus() {
    let w = World::new();
    let free = w.login("free");
    let pack = json!({ "name": "n", "kind": "text", "content": "c" });
    let day = json!({ "day": "2026-12-15", "score": 1, "wpm": 1, "accuracy": 1 });
    let all = [
        ("POST", "/api/runs", run(json!({}))),
        ("GET", "/api/runs", Value::Null),
        ("GET", "/api/stats?layout=qwerty", Value::Null),
        ("GET", "/api/packs", Value::Null),
        ("POST", "/api/packs", pack.clone()),
        ("GET", "/api/packs/p_1", Value::Null),
        ("PUT", "/api/packs/p_1", pack),
        ("DELETE", "/api/packs/p_1", Value::Null),
        ("POST", "/api/daily", day),
    ];
    for (method, path, body) in all {
        let body = (!body.is_null()).then_some(body);
        assert_eq!(w.call(method, path, Opt { body: body.clone(), ..Opt::default() }).error(), (401, "login_required".into()), "{method} {path}");
        assert_eq!(
            w.call(method, path, Opt { body: body.clone(), cookie: Some("ks_session=nope".into()), ..Opt::default() }).error(),
            (401, "login_required".into()),
            "{method} {path}"
        );
        assert_eq!(w.call(method, path, Opt { body, cookie: Some(free.clone()), ..Opt::default() }).error(), (402, "plus_required".into()), "{method} {path}");
    }
    for t in ["runs", "key_stats", "packs", "daily"] {
        assert_eq!(w.db.count(t), 0, "{t}");
    }
    // Plus that was taken back (a refund) closes the door again
    w.give_plus("free");
    assert_eq!(w.get("/api/runs", &free).status(), 200);
    w.db.0.execute("UPDATE users SET plus_since = NULL", []).unwrap();
    assert_eq!(w.get("/api/runs", &free).error(), (402, "plus_required".into()));
}

#[test]
fn runs_are_stored_listed_newest_first_and_seen_only_by_their_owner() {
    let w = World::new();
    let a = w.plus_user("a");
    let b = w.plus_user("b");
    let posted = w.send("POST", "/api/runs", &a, run(json!({})));
    assert_eq!(posted.status(), 200);
    let id = posted.json()["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("r_"));
    w.send_at("POST", "/api/runs", &a, run(json!({ "at": NOW + MIN, "mode": "sprint", "wpm": 60, "score": 7 })), NOW + MIN);
    w.send_at("POST", "/api/runs", &a, run(json!({ "at": NOW + 2 * MIN, "mode": "keys" })), NOW + 2 * MIN);
    w.send("POST", "/api/runs", &b, run(json!({ "mode": "code" })));

    let list = w.get("/api/runs", &a).json();
    let runs = list["runs"].as_array().unwrap();
    assert_eq!(runs.iter().map(|r| r["mode"].as_str().unwrap()).collect::<Vec<_>>(), vec!["keys", "sprint", "words"]);
    // the whole shape, without the keys; a whole wpm is a number like any other
    assert_eq!(
        runs[2],
        json!({ "id": id, "mode": "words", "variant": "en", "layout": "qwerty", "durationMs": 60_000, "score": 1200, "wpm": 52.5, "accuracy": 0.97, "level": 4, "chars": 260, "at": NOW })
    );
    assert_eq!((runs[1]["wpm"].as_f64(), runs[1]["score"].as_i64()), (Some(60.0), Some(7)));
    assert_eq!(list.as_object().unwrap().len(), 1);

    // pages: a limit, and what is older than the last one shown
    let page = w.get("/api/runs?limit=2", &a).json();
    assert_eq!(page["runs"].as_array().unwrap().len(), 2);
    let older = w.get(&format!("/api/runs?limit=2&before={}", page["runs"][1]["at"]), &a).json();
    assert_eq!(older["runs"].as_array().unwrap().iter().map(|r| r["mode"].as_str().unwrap()).collect::<Vec<_>>(), vec!["words"]);
    assert_eq!(w.get("/api/runs?limit=0", &a).json()["runs"].as_array().unwrap().len(), 1);
    assert_eq!(w.get("/api/runs?limit=9999&before=abc", &a).json()["runs"].as_array().unwrap().len(), 3);

    // B sees B's
    let theirs = w.get("/api/runs", &b).json();
    assert_eq!(theirs["runs"].as_array().unwrap().iter().map(|r| r["mode"].as_str().unwrap()).collect::<Vec<_>>(), vec!["code"]);
    // the keys are stored with the run, as whole numbers
    assert_eq!(
        serde_json::from_str::<Value>(&w.db.rows(&format!("SELECT keys FROM runs WHERE id = '{id}'"))[0].text("keys")).unwrap(),
        json!({ "a": [10, 1, 1500], "b": [5, 0, 900] })
    );
}

#[test]
fn a_run_is_checked_before_it_is_stored() {
    let w = World::new();
    let a = w.plus_user("a");
    let post = |extra: Value| w.send("POST", "/api/runs", &a, run(extra));
    let many: serde_json::Map<String, Value> = (0..151).map(|i| (char::from_u32(0x100 + i).unwrap().to_string(), json!([1, 0, 1]))).collect();
    let bad = [
        json!({ "mode": 7 }),
        json!({ "mode": "m".repeat(25) }),
        json!({ "variant": "v".repeat(41) }),
        json!({ "layout": null }),
        json!({ "layout": "l".repeat(25) }),
        json!({ "durationMs": -1 }),
        json!({ "durationMs": "60000" }),
        json!({ "durationMs": 86_400_001 }),
        json!({ "score": -5 }),
        json!({ "score": 1e12 }),
        json!({ "wpm": -1 }),
        json!({ "wpm": 1001 }),
        json!({ "wpm": "fast" }),
        json!({ "accuracy": 1.01 }),
        json!({ "accuracy": -0.1 }),
        json!({ "accuracy": 97 }),
        json!({ "level": -1 }),
        json!({ "chars": 1e7 }),
        json!({ "at": "now" }),
        json!({ "keys": [] }),
        json!({ "keys": "a" }),
        json!({ "keys": { "": [1, 0, 1] } }),
        json!({ "keys": { "abc": [1, 0, 1] } }),
        json!({ "keys": { "😀a": [1, 0, 1] } }),
        json!({ "keys": { "\u{0}": [1, 0, 1] } }),
        json!({ "keys": { "a": [1, 0] } }),
        json!({ "keys": { "a": [1, 0, 1, 1] } }),
        json!({ "keys": { "a": [1, -1, 1] } }),
        json!({ "keys": { "a": [1, "0", 1] } }),
        json!({ "keys": { "a": [1e7, 0, 1] } }),
        json!({ "keys": { "a": { "hits": 1 } } }),
        json!({ "keys": many }),
    ];
    for extra in bad {
        assert_eq!(post(extra.clone()).error(), (400, "bad_run".into()), "{extra}");
    }
    let mut missing = run(json!({}));
    missing.as_object_mut().unwrap().remove("score");
    assert_eq!(w.send("POST", "/api/runs", &a, missing).error(), (400, "bad_run".into()));
    assert_eq!(w.db.count("runs"), 0);
    assert_eq!(w.db.count("key_stats"), 0);

    // what is fine: the limits themselves, 150 keys, a key of two units (an emoji, a letter with a combining accent),
    // no keys at all, numbers with decimals where whole ones are stored
    let most: serde_json::Map<String, Value> = (0..150).map(|i| (char::from_u32(0x100 + i).unwrap().to_string(), json!([1, 0, 1]))).collect();
    let good = [
        json!({ "mode": "m".repeat(24), "variant": "v".repeat(40), "layout": "l".repeat(24), "durationMs": 86_400_000, "wpm": 1000, "accuracy": 1, "level": 0, "chars": 0, "score": 0 }),
        json!({ "variant": "", "accuracy": 0, "wpm": 0 }),
        json!({ "keys": most }),
        json!({ "keys": { "😀": [1, 0, 1], "e\u{301}": [1, 0, 1], " ": [1, 0, 1], "\"": [1, 0, 1], "\\": [1, 0, 1], "\n": [1, 0, 1], "æ": [1, 0, 1] } }),
        json!({ "keys": {} }),
        json!({ "durationMs": 1234.6, "score": 9.5, "level": 2.2, "chars": 10.4, "keys": { "a": [1.4, 0.6, 99.5] } }),
    ];
    for extra in good {
        assert_eq!(post(extra.clone()).status(), 200, "{extra}");
    }
    let mut none = run(json!({}));
    none.as_object_mut().unwrap().remove("keys");
    none.as_object_mut().unwrap().remove("at");
    assert_eq!(w.send("POST", "/api/runs", &a, none).status(), 200);
    let rounded = &w.db.rows("SELECT duration_ms, score, level, chars, keys FROM runs WHERE duration_ms = 1235")[0];
    assert_eq!((rounded.int("score"), rounded.int("level"), rounded.int("chars"), rounded.text("keys")), (10, 2, 10, "{\"a\":[1,1,100]}".to_string()));

    // the player's clock is held to a day from ours
    let b = w.plus_user("b");
    for at in [0, NOW - 400 * DAY, NOW + 400 * DAY, NOW - 3_600_000] {
        assert_eq!(w.send("POST", "/api/runs", &b, run(json!({ "at": at }))).status(), 200);
    }
    let mut ats: Vec<i64> = w.get("/api/runs", &b).json()["runs"].as_array().unwrap().iter().map(|r| r["at"].as_i64().unwrap()).collect();
    ats.sort_unstable();
    assert_eq!(ats, vec![NOW - DAY, NOW - DAY, NOW - 3_600_000, NOW + DAY]);
}

#[test]
fn the_keys_of_every_run_are_added_up_per_layout() {
    let w = World::new();
    let a = w.plus_user("a");
    let b = w.plus_user("b");
    let keys = |cookie: &str, layout: &str| w.get(&format!("/api/stats?layout={layout}"), cookie).json()["keys"].clone();
    w.send("POST", "/api/runs", &a, run(json!({ "keys": { "a": [10, 1, 1500], "b": [5, 0, 900], "\"": [1, 1, 10] } })));
    assert_eq!(
        keys(&a, "qwerty"),
        json!({ "a": { "hits": 10, "misses": 1, "ms": 1500 }, "b": { "hits": 5, "misses": 0, "ms": 900 }, "\"": { "hits": 1, "misses": 1, "ms": 10 } })
    );
    w.send_at("POST", "/api/runs", &a, run(json!({ "keys": { "a": [1, 2, 300], "A": [4, 0, 40], "😀": [1, 0, 5] } })), NOW + MIN);
    assert_eq!(
        keys(&a, "qwerty"),
        json!({ "a": { "hits": 11, "misses": 3, "ms": 1800 }, "A": { "hits": 4, "misses": 0, "ms": 40 }, "b": { "hits": 5, "misses": 0, "ms": 900 }, "\"": { "hits": 1, "misses": 1, "ms": 10 }, "😀": { "hits": 1, "misses": 0, "ms": 5 } })
    );
    // another layout is counted on its own; without a layout the answer is all of them together
    w.send_at("POST", "/api/runs", &a, run(json!({ "layout": "dvorak", "keys": { "a": [100, 0, 1] } })), NOW + 2 * MIN);
    assert_eq!(keys(&a, "dvorak"), json!({ "a": { "hits": 100, "misses": 0, "ms": 1 } }));
    assert_eq!(keys(&a, "qwerty")["a"], json!({ "hits": 11, "misses": 3, "ms": 1800 }));
    assert_eq!(keys(&a, "colemak"), json!({}));
    assert_eq!(w.get("/api/stats", &a).json()["keys"]["a"], json!({ "hits": 111, "misses": 3, "ms": 1801 }));
    // and another user's keys are their own
    w.send("POST", "/api/runs", &b, run(json!({ "keys": { "a": [7, 7, 7] } })));
    assert_eq!(keys(&b, "qwerty"), json!({ "a": { "hits": 7, "misses": 7, "ms": 7 } }));
    assert_eq!(keys(&a, "qwerty")["a"], json!({ "hits": 11, "misses": 3, "ms": 1800 }));
    assert_eq!(w.db.count("key_stats"), 7);
}

#[test]
fn stats_give_totals_best_speeds_and_the_last_days_with_activity() {
    let w = World::new();
    let a = w.plus_user("a");
    let empty = w.get("/api/stats?layout=qwerty", &a).json();
    assert_eq!(empty, json!({ "keys": {}, "totals": { "runs": 0, "chars": 0, "timeMs": 0, "bestWpm": {} }, "days": [] }));

    let post = |day: i64, extra: Value| {
        let at = NOW + day * DAY;
        let mut body = run(extra);
        body["at"] = json!(at);
        assert_eq!(w.send_at("POST", "/api/runs", &a, body, at).status(), 200);
    };
    post(0, json!({ "mode": "words", "wpm": 40, "chars": 100, "durationMs": 30_000 }));
    post(0, json!({ "mode": "words", "wpm": 51, "chars": 200, "durationMs": 60_000 }));
    post(0, json!({ "mode": "sprint", "wpm": 70.5, "chars": 300, "durationMs": 15_000, "layout": "dvorak" }));
    post(2, json!({ "mode": "words", "wpm": 45, "chars": 50, "durationMs": 10_000 }));
    let s = w.get("/api/stats?layout=qwerty", &a).json();
    assert_eq!(s["totals"], json!({ "runs": 4, "chars": 650, "timeMs": 115_000, "bestWpm": { "words": 51.0, "sprint": 70.5 } }));
    // a day without a game is not in the list; a day's speed is the average of its games
    assert_eq!(s["days"], json!([{ "day": "2026-12-15", "runs": 3, "chars": 600, "wpm": 53.8 }, { "day": "2026-12-17", "runs": 1, "chars": 50, "wpm": 45.0 }]));

    // more than sixty days with activity: the last sixty, oldest first
    for day in 3..70 {
        post(day, json!({}));
    }
    let days = w.get("/api/stats", &a).json()["days"].as_array().unwrap().clone();
    assert_eq!(days.len(), 60);
    assert_eq!((days[0]["day"].as_str(), days[59]["day"].as_str()), (Some("2026-12-25"), Some("2027-02-22")));
    // another user starts from nothing
    let b = w.plus_user("b");
    assert_eq!(w.get("/api/stats", &b).json()["totals"]["runs"], 0);
}

#[test]
fn the_newest_two_thousand_runs_are_kept_and_twenty_a_minute_are_taken() {
    let w = World::new();
    let a = w.plus_user("a");
    let b = w.plus_user("b");
    let (id_a, id_b) = (w.user_id("a"), w.user_id("b"));
    // 2000 old runs for A and three for B, written straight to the table
    w.db.0.execute_batch("BEGIN").unwrap();
    for i in 0..2000i64 {
        w.db.0
            .execute(
                "INSERT INTO runs VALUES (?1, ?2, ?3, ?3, 'm', '', 'qwerty', 1, 1, 1, 1, 1, 1, '{}')",
                rusqlite::params![format!("old{i:04}"), id_a, NOW - DAY + i],
            )
            .unwrap();
    }
    for i in 0..3i64 {
        w.db.0
            .execute(
                "INSERT INTO runs VALUES (?1, ?2, ?3, ?3, 'm', '', 'qwerty', 1, 1, 1, 1, 1, 1, '{}')",
                rusqlite::params![format!("b{i}"), id_b, NOW - 2 * DAY],
            )
            .unwrap();
    }
    w.db.0.execute_batch("COMMIT").unwrap();
    let count = |id: &str| w.db.rows(&format!("SELECT COUNT(*) AS n FROM runs WHERE user_id = '{id}'"))[0].int("n");

    assert_eq!(w.send("POST", "/api/runs", &a, run(json!({}))).status(), 200);
    assert_eq!(count(&id_a), 2000);
    // the oldest went, the new one is there, and nobody else's were touched
    assert_eq!(w.db.rows("SELECT id FROM runs WHERE id = 'old0000'").len(), 0);
    assert_eq!(w.db.rows("SELECT id FROM runs WHERE id = 'old0001'").len(), 1);
    assert_eq!(w.get("/api/runs?limit=1", &a).json()["runs"][0]["at"], json!(NOW));
    assert_eq!(count(&id_b), 3);
    // what is kept is what was stored last by our clock: a run that says it is from yesterday is not dropped by its own request
    let old = w.send("POST", "/api/runs", &a, run(json!({ "at": NOW - DAY }))).json()["id"].as_str().unwrap().to_string();
    assert_eq!(count(&id_a), 2000);
    assert_eq!(w.db.rows("SELECT id FROM runs WHERE id = 'old0001'").len(), 0);
    assert_eq!(w.db.rows(&format!("SELECT id FROM runs WHERE id = '{old}'")).len(), 1);

    // twenty in a minute, then a pause is asked for; a minute later it goes again, and B was never held back
    for i in 2..20 {
        assert_eq!(w.send("POST", "/api/runs", &a, run(json!({}))).status(), 200, "{i}");
    }
    assert_eq!(w.send("POST", "/api/runs", &a, run(json!({}))).error(), (429, "rate_limited".into()));
    assert_eq!(w.send("POST", "/api/runs", &b, run(json!({}))).status(), 200);
    assert_eq!(w.send_at("POST", "/api/runs", &a, run(json!({})), NOW + MIN + 1).status(), 200);
    assert_eq!(count(&id_a), 2000);
}

#[test]
fn packs_are_made_changed_and_deleted_by_their_owner_only() {
    let w = World::new();
    let a = w.plus_user("a");
    let b = w.plus_user("b");
    assert_eq!(w.get("/api/packs", &a).json(), json!({ "packs": [] }));
    let made = w.send("POST", "/api/packs", &a, json!({ "name": "  Fjell  ", "kind": "words", "content": "tind\nvidde\nbre" }));
    assert_eq!(made.status(), 200);
    let id = made.json()["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("p_"));
    let second = w.send_at("POST", "/api/packs", &a, json!({ "name": "Kode", "kind": "code", "content": "fn main() {}\n\tå😀" }), NOW + MIN).json()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // the list is the newest change first, without the content; one pack has it
    assert_eq!(
        w.get("/api/packs", &a).json(),
        json!({ "packs": [{ "id": second, "name": "Kode", "kind": "code", "updatedAt": NOW + MIN, "size": 16 }, { "id": id, "name": "Fjell", "kind": "words", "updatedAt": NOW, "size": 14 }] })
    );
    let path = format!("/api/packs/{id}");
    assert_eq!(w.get(&path, &a).json(), json!({ "id": id, "name": "Fjell", "kind": "words", "content": "tind\nvidde\nbre", "updatedAt": NOW }));
    assert_eq!(w.get(&format!("/api/packs/{second}"), &a).json()["content"], "fn main() {}\n\tå😀");

    let put = w.send_at("PUT", &path, &a, json!({ "name": "Fjell 2", "kind": "text", "content": "Over vidda." }), NOW + 2 * MIN);
    assert_eq!(put.json(), json!({ "id": id }));
    assert_eq!(w.get(&path, &a).json(), json!({ "id": id, "name": "Fjell 2", "kind": "text", "content": "Over vidda.", "updatedAt": NOW + 2 * MIN }));
    assert_eq!(w.get("/api/packs", &a).json()["packs"][0]["id"], json!(id));

    // B has none, and cannot read, change or delete A's: to B it does not exist
    assert_eq!(w.get("/api/packs", &b).json(), json!({ "packs": [] }));
    assert_eq!(w.get(&path, &b).error(), (404, "not_found".into()));
    assert_eq!(w.send("PUT", &path, &b, json!({ "name": "x", "kind": "text", "content": "x" })).error(), (404, "not_found".into()));
    assert_eq!(w.call("DELETE", &path, Opt { cookie: Some(b.clone()), ..Opt::default() }).error(), (404, "not_found".into()));
    assert_eq!(w.get(&path, &a).json()["name"], "Fjell 2");

    let del = w.call("DELETE", &path, Opt { cookie: Some(a.clone()), ..Opt::default() });
    assert_eq!(del.json(), json!({ "ok": true }));
    assert_eq!(w.get(&path, &a).error(), (404, "not_found".into()));
    assert_eq!(w.call("DELETE", &path, Opt { cookie: Some(a.clone()), ..Opt::default() }).error(), (404, "not_found".into()));
    assert_eq!(w.get("/api/packs", &a).json()["packs"].as_array().unwrap().len(), 1);
}

#[test]
fn a_pack_is_checked_and_fifty_is_the_most() {
    let w = World::new();
    let a = w.plus_user("a");
    let b = w.plus_user("b");
    let pack = |name: &str, kind: &str, content: &str| json!({ "name": name, "kind": kind, "content": content });
    let bad = [
        pack("", "text", "c"),
        pack("   ", "text", "c"),
        pack(&"n".repeat(61), "text", "c"),
        pack("n", "music", "c"),
        pack("n", "", "c"),
        pack("n", "text", ""),
        pack("n", "text", &"c".repeat(20_001)),
        json!({ "name": 1, "kind": "text", "content": "c" }),
        json!({ "name": "n", "kind": "text" }),
        json!({ "name": "n", "kind": "text", "content": ["c"] }),
    ];
    for body in bad {
        assert_eq!(w.send("POST", "/api/packs", &a, body.clone()).error(), (400, "bad_pack".into()), "{}", &body.to_string()[..40.min(body.to_string().len())]);
    }
    assert_eq!(w.db.count("packs"), 0);
    // the limits themselves, with characters that take room in JSON: accepted, and what comes back is what went in
    let content = "æ\n\"".repeat(6666) + "xx";
    assert_eq!(content.encode_utf16().count(), 20_000);
    let made = w.send("POST", "/api/packs", &a, pack(&"n".repeat(60), "code", &content));
    assert_eq!(made.status(), 200);
    let id = made.json()["id"].as_str().unwrap().to_string();
    assert_eq!(w.get(&format!("/api/packs/{id}"), &a).json()["content"].as_str(), Some(content.as_str()));
    // a change is checked like a new one
    assert_eq!(w.send("PUT", &format!("/api/packs/{id}"), &a, pack("n", "nope", "c")).error(), (400, "bad_pack".into()));
    // a body that is far too large is not read as a pack at all
    let huge = Opt { cookie: Some(a.clone()), body: Some(pack("n", "text", &"\u{1F600}".repeat(40_000))), ..Opt::default() };
    assert_eq!(w.call("POST", "/api/packs", huge).error(), (413, "too_large".into()));

    for i in 1..50 {
        assert_eq!(w.send("POST", "/api/packs", &a, pack(&format!("p{i}"), "words", "a b c")).status(), 200, "{i}");
    }
    assert_eq!(w.send("POST", "/api/packs", &a, pack("one too many", "words", "a b c")).error(), (409, "too_many".into()));
    assert_eq!(w.get("/api/packs", &a).json()["packs"].as_array().unwrap().len(), 50);
    // changing one is still fine, another user has their own fifty, and deleting one makes room
    assert_eq!(w.send("PUT", &format!("/api/packs/{id}"), &a, pack("n", "text", "c")).status(), 200);
    assert_eq!(w.send("POST", "/api/packs", &b, pack("mine", "words", "a")).status(), 200);
    assert_eq!(w.call("DELETE", &format!("/api/packs/{id}"), Opt { cookie: Some(a.clone()), ..Opt::default() }).status(), 200);
    assert_eq!(w.send("POST", "/api/packs", &a, pack("room again", "words", "a b c")).status(), 200);
}

#[test]
fn the_daily_challenge_is_the_same_for_everybody_and_plus_keeps_a_streak() {
    let w = World::new();
    // everybody: the day (UTC) and its seed, the same every time and another one tomorrow
    let public = w.call("GET", "/api/daily", Opt { no_origin: true, ..Opt::default() });
    assert_eq!(public.json(), json!({ "day": "2026-12-15", "seed": daily_seed("2026-12-15") }));
    assert_eq!(public.header("cache-control"), Some("no-store"));
    assert_eq!(daily_seed("2026-12-15"), 0xfa01_ed9d);
    assert_ne!(daily_seed("2026-12-15"), daily_seed("2026-12-16"));
    let late = w.call("GET", "/api/daily", Opt { at: Some(NOW + 12 * 60 * MIN), ..Opt::default() }).json();
    assert_eq!(late, json!({ "day": "2026-12-16", "seed": daily_seed("2026-12-16") }));
    // logged in without Plus: the same as everybody
    let free = w.login("free");
    assert_eq!(w.get("/api/daily", &free).json(), public.json());

    let a = w.plus_user("a");
    let at = |day: i64| NOW + day * DAY;
    let name = |day: i64| keysmash_core::util::day_string(keysmash_core::util::day_number(at(day)));
    let get = |day: i64| w.call("GET", "/api/daily", Opt { cookie: Some(a.clone()), at: Some(at(day)), ..Opt::default() }).json();
    let post =
        |on: i64, day: i64, score: i64| w.send_at("POST", "/api/daily", &a, json!({ "day": name(day), "score": score, "wpm": 50.5, "accuracy": 0.9 }), at(on));
    assert_eq!(get(0), json!({ "day": "2026-12-15", "seed": daily_seed("2026-12-15"), "streak": 0, "best": 0, "done": false, "result": null }));

    assert_eq!(post(0, 0, 100).json(), json!({ "streak": 1, "best": 1, "done": true }));
    assert_eq!(
        get(0),
        json!({ "day": "2026-12-15", "seed": daily_seed("2026-12-15"), "streak": 1, "best": 1, "done": true, "result": { "day": "2026-12-15", "score": 100, "wpm": 50.5, "accuracy": 0.9, "at": NOW } })
    );
    // the first result of a day stands
    assert_eq!(post(0, 0, 999).json(), json!({ "streak": 1, "best": 1, "done": true }));
    assert_eq!(get(0)["result"]["score"], 100);

    // the next morning: the streak still runs (it ends yesterday), today is not done
    let next = get(1);
    assert_eq!((next["streak"].as_i64(), next["done"].as_bool(), next["result"].is_null()), (Some(1), Some(false), true));
    assert_eq!(post(1, 1, 1).json()["streak"], 2);
    assert_eq!(post(2, 2, 1).json(), json!({ "streak": 3, "best": 3, "done": true }));
    // a day is missed: on day 4 the streak is gone, the best one is remembered
    assert_eq!(get(3)["streak"], 3);
    let missed = get(4);
    assert_eq!((missed["streak"].as_i64(), missed["best"].as_i64()), (Some(0), Some(3)));
    assert_eq!(post(4, 4, 1).json(), json!({ "streak": 1, "best": 3, "done": true }));
    // yesterday's can still be handed in (the player was in another time zone): it joins the days up
    assert_eq!(post(4, 3, 1).json(), json!({ "streak": 5, "best": 5, "done": true }));

    // only today's or yesterday's day, written as a date
    for (day, code) in [(name(2), "bad_day"), (name(5), "bad_day"), ("2026-13-01".to_string(), "bad_daily"), ("today".to_string(), "bad_daily")] {
        let res = w.send_at("POST", "/api/daily", &a, json!({ "day": day, "score": 1, "wpm": 1, "accuracy": 1 }), at(4));
        assert_eq!(res.error(), (400, code.to_string()), "{day}");
    }
    for body in [
        json!({ "day": name(4) }),
        json!({ "day": name(4), "score": -1, "wpm": 1, "accuracy": 1 }),
        json!({ "day": name(4), "score": 1, "wpm": 1, "accuracy": 2 }),
        json!({ "score": 1, "wpm": 1, "accuracy": 1 }),
    ] {
        assert_eq!(w.send_at("POST", "/api/daily", &a, body, at(4)).error(), (400, "bad_daily".into()));
    }
    // another user has a streak of their own
    let b = w.plus_user("b");
    assert_eq!(w.call("GET", "/api/daily", Opt { cookie: Some(b), at: Some(at(4)), ..Opt::default() }).json()["streak"], 0);
    assert_eq!(w.db.count("daily"), 5);
}

#[test]
fn streaks_count_consecutive_days_ending_today_or_yesterday() {
    assert_eq!(streaks(&[], 100), (0, 0));
    assert_eq!(streaks(&[100], 100), (1, 1));
    assert_eq!(streaks(&[99], 100), (1, 1));
    assert_eq!(streaks(&[98], 100), (0, 1));
    assert_eq!(streaks(&[98, 99, 100], 100), (3, 3));
    assert_eq!(streaks(&[100, 98, 99, 99], 100), (3, 3), "any order, and a day twice is one day");
    assert_eq!(streaks(&[97, 98, 99], 100), (3, 3));
    assert_eq!(streaks(&[90, 91, 92, 93, 99, 100], 100), (2, 4));
    assert_eq!(streaks(&[90, 91, 92, 93, 95], 100), (0, 4));
    assert_eq!(streaks(&[99, 101], 100), (1, 1), "a day in the future is not part of today's streak");
    // across a month and a year
    let d = |s: &str| keysmash_core::util::parse_day(s).unwrap();
    assert_eq!(streaks(&[d("2026-12-30"), d("2026-12-31"), d("2027-01-01")], d("2027-01-01")), (3, 3));
    assert_eq!(streaks(&[d("2024-02-28"), d("2024-02-29"), d("2024-03-01")], d("2024-03-02")), (3, 3));
}
