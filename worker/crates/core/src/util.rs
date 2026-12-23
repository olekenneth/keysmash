//! Small helpers shared by the routes: encoding, hashing, form bodies and dates. Nothing here knows about accounts.

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

pub const DAY_MS: i64 = 24 * 3600 * 1000;

/// Where random bytes come from: WebCrypto in the Worker, anything in a test.
pub trait Random {
    fn fill(&self, buf: &mut [u8]);
}

/// A random token of `bytes` bytes, base64url without padding.
pub fn random_token(rng: &impl Random, bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rng.fill(&mut buf);
    b64url(&buf)
}

pub fn b64url(data: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(data)
}

pub fn unb64url(s: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok()
}

pub fn b64(data: &[u8]) -> String {
    STANDARD.encode(data)
}

pub fn hex(data: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(data.len() * 2);
    for b in data {
        out.push(DIGITS[(b >> 4) as usize] as char);
        out.push(DIGITS[(b & 15) as usize] as char);
    }
    out
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

pub fn sha256_hex(s: &str) -> String {
    hex(&sha256(s.as_bytes()))
}

pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes a key of any length");
    mac.update(message);
    mac.finalize().into_bytes().into()
}

pub fn hmac_hex(key: &str, message: &[u8]) -> String {
    hex(&hmac_sha256(key.as_bytes(), message))
}

/// Compares through SHA-256 digests, so neither the length nor the content of a secret shows in the timing.
pub fn same_secret(a: &str, b: &str) -> bool {
    let (x, y) = (sha256(a.as_bytes()), sha256(b.as_bytes()));
    x.iter().zip(y.iter()).fold(0u8, |acc, (p, q)| acc | (p ^ q)) == 0
}

/// Percent-encodes a value for a query string or a form body.
pub fn enc(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push_str(&hex(&[b]).to_ascii_uppercase());
        }
    }
    out
}

/// The opposite of `enc`, for what a browser or a server sends ("+" is a space). Bytes that are not UTF-8 are replaced.
pub fn dec(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let digit = |j: usize| bytes.get(j).and_then(|c| (*c as char).to_digit(16));
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' => match (digit(i + 1), digit(i + 2)) {
                (Some(h), Some(l)) => {
                    out.push((h * 16 + l) as u8);
                    i += 2;
                }
                _ => out.push(b'%'),
            },
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A query string or a form body as pairs, in the order they came.
pub fn pairs(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (dec(k), dec(v))
        })
        .collect()
}

/// Pairs as a query string or a form body.
pub fn form(fields: &[(&str, &str)]) -> String {
    fields.iter().map(|(k, v)| format!("{}={}", enc(k), enc(v))).collect::<Vec<_>>().join("&")
}

/// The number of the UTC day an instant is in (days since 1970-01-01).
pub fn day_number(ms: i64) -> i64 {
    ms.div_euclid(DAY_MS)
}

/// A day number as YYYY-MM-DD (the proleptic Gregorian calendar; Howard Hinnant's civil_from_days).
pub fn day_string(day: i64) -> String {
    let z = day + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

/// YYYY-MM-DD as a day number; None for anything that is not a real date written exactly that way.
pub fn parse_day(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let num =
        |r: std::ops::Range<usize>| -> Option<i64> { s.get(r)?.bytes().try_fold(0i64, |acc, c| c.is_ascii_digit().then(|| acc * 10 + (c - b'0') as i64)) };
    let (y, m, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let day = era * 146_097 + doe - 719_468;
    // 31 February and the like come back as another date.
    (day_string(day) == s).then_some(day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_vectors() {
        assert_eq!(sha256_hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        // RFC 4231, test case 2
        assert_eq!(hmac_hex("Jefe", b"what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
        assert_eq!(unb64url(&b64url(b"\xff\xfe\x00")).unwrap(), b"\xff\xfe\x00");
        assert!(same_secret("a", "a") && !same_secret("a", "b") && !same_secret("a", "aa"));
    }

    #[test]
    fn forms_round_trip() {
        let body = form(&[("a b", "æ&=/{X}"), ("expand[]", "x")]);
        assert_eq!(body, "a%20b=%C3%A6%26%3D%2F%7BX%7D&expand%5B%5D=x");
        assert_eq!(pairs(&body), vec![("a b".to_string(), "æ&=/{X}".to_string()), ("expand[]".to_string(), "x".to_string())]);
        assert_eq!(pairs("a=1+2&b&c=%zz"), vec![("a".into(), "1 2".into()), ("b".into(), "".into()), ("c".into(), "%zz".into())]);
    }

    #[test]
    fn days() {
        assert_eq!(day_string(0), "1970-01-01");
        assert_eq!(day_string(day_number(1_797_336_000_000)), "2026-12-15");
        assert_eq!(day_string(day_number(-1)), "1969-12-31");
        for s in ["1970-01-01", "2024-02-29", "2026-12-15", "2000-12-31"] {
            assert_eq!(day_string(parse_day(s).unwrap()), s);
        }
        assert_eq!(parse_day("2026-12-16").unwrap() - parse_day("2026-12-15").unwrap(), 1);
        for s in ["2026-02-30", "2025-02-29", "2026-13-01", "2026-1-01", "2026-12-15T", "abcd-ef-gh", ""] {
            assert_eq!(parse_day(s), None, "{s}");
        }
    }
}
