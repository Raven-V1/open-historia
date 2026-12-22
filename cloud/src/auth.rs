//! Who is asking. All cryptography lives in this file, and all of it is done by
//! the platform's own WebCrypto; nothing is implemented here.
//!
//! Cloudflare Access signs every request it lets through (the
//! Cf-Access-Jwt-Assertion header). That token is checked again here because a
//! Worker can be reached on addresses Access may not cover. Missing settings
//! mean everyone is refused.

use std::cell::RefCell;

use js_sys::{Array, Object, Reflect, Uint8Array};
use serde::Deserialize;
use wasm_bindgen::{JsCast, JsValue};
use worker::{Date, Env, Fetch, Request, Result, Url};

const KEYS_TTL_MS: u64 = 60 * 60 * 1000;
const KEYS_RETRY_MS: u64 = 60 * 1000;
const MAX_TOKEN_BYTES: usize = 16 * 1024;

pub struct Player {
    pub email: String,
    /// What the database stores instead of the email. The "v1:" label lets the
    /// method be replaced later without confusing old rows with new ones.
    pub owner: String,
}

#[derive(Deserialize)]
struct Header {
    alg: String,
    kid: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Audience {
    One(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
struct Claims {
    aud: Audience,
    iss: String,
    exp: f64,
    nbf: Option<f64>,
    email: Option<String>,
}

#[derive(Clone, Deserialize)]
struct Jwk {
    kid: String,
    kty: String,
    n: String,
    e: String,
}

#[derive(Deserialize)]
struct Jwks {
    keys: Vec<Jwk>,
}

#[derive(Default)]
struct KeyCache {
    url: String,
    at: u64,
    keys: Vec<Jwk>,
}

thread_local! {
    static KEYS: RefCell<KeyCache> = RefCell::default();
}

/// The signed-in player, or None for anything that does not check out.
pub async fn player(req: &Request, env: &Env) -> Option<Player> {
    let token = req.headers().get("cf-access-jwt-assertion").ok()??;
    let team = team_url(&env.var("ACCESS_TEAM_DOMAIN").ok()?.to_string())?;
    let audience = env.var("ACCESS_AUD").ok()?.to_string();
    if audience.trim().is_empty() || token.len() > MAX_TOKEN_BYTES {
        return None;
    }
    let email = verified_email(&token, &team, audience.trim()).await?;
    let owner = format!("v1:{}", sha256_hex(email.as_bytes()).await.ok()?);
    Some(Player { email, owner })
}

fn team_url(setting: &str) -> Option<String> {
    let host = setting
        .trim()
        .trim_start_matches("https://")
        .trim_end_matches('/');
    let ok = host.ends_with(".cloudflareaccess.com")
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    ok.then(|| format!("https://{host}"))
}

async fn verified_email(token: &str, team: &str, audience: &str) -> Option<String> {
    let mut parts = token.split('.');
    let (head, body, signature) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    let header: Header = serde_json::from_slice(&base64url(head)?).ok()?;
    if header.alg != "RS256" {
        return None;
    }
    let key = signing_key(team, &header.kid).await?;
    let signed = &token[..head.len() + 1 + body.len()];
    if !signature_ok(&key, &base64url(signature)?, signed.as_bytes())
        .await
        .unwrap_or(false)
    {
        return None;
    }
    let claims: Claims = serde_json::from_slice(&base64url(body)?).ok()?;
    claims_email(
        claims,
        team,
        audience,
        Date::now().as_millis() as f64 / 1000.0,
    )
}

fn claims_email(claims: Claims, team: &str, audience: &str, now: f64) -> Option<String> {
    let for_us = match &claims.aud {
        Audience::One(one) => one == audience,
        Audience::Many(many) => many.iter().any(|a| a == audience),
    };
    let started = claims.nbf.is_none_or(|nbf| nbf <= now + 60.0);
    if !for_us || claims.iss != team || claims.exp <= now || !started {
        return None;
    }
    let email = claims.email?.trim().to_lowercase();
    (!email.is_empty()).then_some(email)
}

/// The team's public key with this id. The list is kept for an hour; an id that
/// is not in it is looked up again at most once a minute, so a new key works
/// soon and made-up ids cannot cause a flood of requests.
async fn signing_key(team: &str, kid: &str) -> Option<Jwk> {
    let url = format!("{team}/cdn-cgi/access/certs");
    let now = Date::now().as_millis();
    let (found, fresh) = KEYS.with_borrow(|cache| {
        let age = now.saturating_sub(cache.at);
        let same = cache.url == url;
        let found = cache.keys.iter().find(|k| k.kid == kid).cloned();
        let ttl = if found.is_some() {
            KEYS_TTL_MS
        } else {
            KEYS_RETRY_MS
        };
        (found.filter(|_| same), same && age < ttl)
    });
    if fresh {
        return found;
    }
    let mut response = Fetch::Url(Url::parse(&url).ok()?).send().await.ok()?;
    if response.status_code() != 200 {
        return None;
    }
    let keys = response.json::<Jwks>().await.ok()?.keys;
    let found = keys.iter().find(|k| k.kid == kid).cloned();
    KEYS.with_borrow_mut(|cache| *cache = KeyCache { url, at: now, keys });
    found
}

// ------------------------------------------------------- platform WebCrypto

fn scope() -> web_sys::WorkerGlobalScope {
    js_sys::global().unchecked_into()
}

async fn signature_ok(
    jwk: &Jwk,
    signature: &[u8],
    data: &[u8],
) -> std::result::Result<bool, JsValue> {
    let subtle = scope().crypto()?.subtle();
    let algorithm = object(&[
        ("name", "RSASSA-PKCS1-v1_5".into()),
        ("hash", "SHA-256".into()),
    ])?;
    let key = object(&[
        ("kty", jwk.kty.as_str().into()),
        ("n", jwk.n.as_str().into()),
        ("e", jwk.e.as_str().into()),
    ])?;
    let usages = Array::of1(&"verify".into());
    let imported = subtle.import_key_with_object("jwk", &key, &algorithm, false, &usages)?;
    let imported: web_sys::CryptoKey = js_sys::futures::JsFuture::from(imported)
        .await?
        .unchecked_into();
    let answer = subtle.verify_with_str_and_u8_array_and_u8_array(
        "RSASSA-PKCS1-v1_5",
        &imported,
        signature,
        data,
    )?;
    Ok(js_sys::futures::JsFuture::from(answer).await?.is_truthy())
}

async fn sha256_hex(data: &[u8]) -> std::result::Result<String, JsValue> {
    let digest = scope()
        .crypto()?
        .subtle()
        .digest_with_str_and_u8_array("SHA-256", data)?;
    let bytes = Uint8Array::new(&js_sys::futures::JsFuture::from(digest).await?).to_vec();
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// A random id nobody can guess and no two uploads share.
pub fn random_id() -> Result<String> {
    Ok(scope().crypto()?.random_uuid())
}

fn object(entries: &[(&str, JsValue)]) -> std::result::Result<Object, JsValue> {
    let object = Object::new();
    for (name, value) in entries {
        Reflect::set(&object, &(*name).into(), value)?;
    }
    Ok(object)
}

fn base64url(text: &str) -> Option<Vec<u8>> {
    let standard = text.replace('-', "+").replace('_', "/");
    let binary = scope().atob(&standard).ok()?;
    binary
        .chars()
        .map(|c| u8::try_from(u32::from(c)).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEAM: &str = "https://team.cloudflareaccess.com";

    fn claims(json: &str) -> Option<String> {
        claims_email(serde_json::from_str(json).ok()?, TEAM, "ours", 1000.0)
    }

    #[test]
    fn good_claims_give_a_lower_case_email() {
        let good =
            format!(r#"{{"aud":["other","ours"],"iss":"{TEAM}","exp":1001,"email":" A@B.c "}}"#);
        assert_eq!(claims(&good).as_deref(), Some("a@b.c"));
    }

    #[test]
    fn bad_claims_are_refused() {
        for bad in [
            format!(r#"{{"aud":"theirs","iss":"{TEAM}","exp":1001,"email":"a@b.c"}}"#),
            r#"{"aud":"ours","iss":"https://evil.example","exp":1001,"email":"a@b.c"}"#.into(),
            format!(r#"{{"aud":"ours","iss":"{TEAM}","exp":1000,"email":"a@b.c"}}"#),
            format!(r#"{{"aud":"ours","iss":"{TEAM}","email":"a@b.c"}}"#),
            format!(r#"{{"aud":"ours","iss":"{TEAM}","exp":1001,"nbf":2000,"email":"a@b.c"}}"#),
            format!(r#"{{"aud":"ours","iss":"{TEAM}","exp":1001}}"#),
        ] {
            assert_eq!(claims(&bad), None, "{bad}");
        }
    }

    #[test]
    fn team_setting_must_be_an_access_address() {
        assert_eq!(team_url("team.cloudflareaccess.com").as_deref(), Some(TEAM));
        assert_eq!(
            team_url("https://team.cloudflareaccess.com/").as_deref(),
            Some(TEAM)
        );
        assert_eq!(team_url(""), None);
        assert_eq!(team_url("evil.example"), None);
        assert_eq!(team_url("evil.example/.cloudflareaccess.com"), None);
    }
}
