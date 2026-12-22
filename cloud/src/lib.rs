//! Cloud saves for the self-hosted website.
//!
//! The site stays static. This service answers only /cloud/*, and refuses
//! everything there that is not a signed-in request for a known address.
//!
//!   GET    /cloud/v1/me                                 who is signed in
//!   GET    /cloud/v1/saves                              the player's cloud games
//!   PUT    /cloud/v1/saves/:slot                        upload a new copy
//!   DELETE /cloud/v1/saves/:slot                        delete a game and all its copies
//!   GET    /cloud/v1/saves/:slot/file                   download the newest copy
//!   GET    /cloud/v1/saves/:slot/copies                 list the kept copies
//!   GET    /cloud/v1/saves/:slot/copies/:revision/file  download one of them
//!   POST   /cloud/v1/saves/:slot/copies/:revision/restore

mod auth;
mod limits;
mod saves;

use serde_json::{json, Value};
use worker::{event, Context, Env, Headers, Method, Request, Response, Result};

#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    let path = req.path();
    if path != "/cloud" && !path.starts_with("/cloud/") {
        return env.assets("ASSETS")?.fetch_request(req).await;
    }
    match cloud(req, &env, &path).await {
        Ok(response) => Ok(response),
        Err(error) => {
            worker::console_error!("cloud: {error}");
            fail(500, "The cloud save service failed. Try again.")
        }
    }
}

async fn cloud(req: Request, env: &Env, path: &str) -> Result<Response> {
    let Some(player) = auth::player(&req, env).await else {
        return fail(401, "Not signed in through Cloudflare Access.");
    };
    let method = req.method();
    if method != Method::Get && !from_this_site(&req)? {
        return fail(403, "This change did not come from the game.");
    }

    #[cfg(feature = "crash-test")]
    if path == "/cloud/v1/crash" {
        panic!("crash test");
    }

    let parts: Vec<&str> = path.trim_end_matches('/').split('/').skip(2).collect();
    let store = saves::Store::new(env, player.owner)?;
    match (method, parts.as_slice()) {
        (Method::Get, ["v1", "me"]) => reply(200, &json!({ "email": player.email })),
        (Method::Get, ["v1", "saves"]) => store.list().await,
        (method, ["v1", "saves", slot, rest @ ..]) => {
            if !limits::valid_slot_id(slot) {
                return fail(400, "Bad save id.");
            }
            match (method, rest) {
                (Method::Put, []) => store.upload(req, slot).await,
                (Method::Delete, []) => store.delete(slot).await,
                (Method::Get, ["file"]) => store.download(slot, None).await,
                (Method::Get, ["copies"]) => store.copies(slot).await,
                (Method::Get, ["copies", revision, "file"]) => match revision.parse() {
                    Ok(revision) => store.download(slot, Some(revision)).await,
                    Err(_) => fail(400, "Bad copy number."),
                },
                (Method::Post, ["copies", revision, "restore"]) => match revision.parse() {
                    Ok(revision) => store.restore(&req, slot, revision).await,
                    Err(_) => fail(400, "Bad copy number."),
                },
                _ => fail(404, "Not found."),
            }
        }
        _ => fail(404, "Not found."),
    }
}

/// Browsers put the calling page's address in Origin on every change. Another
/// website cannot fake it, so it cannot save or delete in the player's name.
fn from_this_site(req: &Request) -> Result<bool> {
    let ours = req.url()?.origin().ascii_serialization();
    Ok(req
        .headers()
        .get("origin")?
        .is_some_and(|origin| origin == ours))
}

fn private_headers(content_type: &str) -> Result<Headers> {
    let headers = Headers::new();
    headers.set("content-type", content_type)?;
    headers.set("cache-control", "no-store")?;
    headers.set("x-content-type-options", "nosniff")?;
    headers.set(
        "content-security-policy",
        "default-src 'none'; frame-ancestors 'none'",
    )?;
    headers.set("referrer-policy", "no-referrer")?;
    Ok(headers)
}

fn reply(status: u16, body: &Value) -> Result<Response> {
    Ok(Response::from_bytes(body.to_string().into_bytes())?
        .with_status(status)
        .with_headers(private_headers("application/json; charset=utf-8")?))
}

fn fail(status: u16, message: &str) -> Result<Response> {
    reply(status, &json!({ "error": message }))
}
