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

use std::future::Future;
use std::pin::Pin;

use serde_json::{json, Value};
use worker::{event, Context, Env, Headers, Method, Request, Response, Result, Url};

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
    let url = req.url()?;
    if method != Method::Get && !from_this_site(&req, &url)? {
        return fail(403, "This change did not come from the game.");
    }

    #[cfg(feature = "crash-test")]
    if path == "/cloud/v1/crash" {
        panic!("crash test");
    }

    let parts: Vec<&str> = path.trim_end_matches('/').split('/').skip(2).collect();
    let store = saves::Store::new(env, player.owner)?;
    // Boxed so that each operation stays a separate piece of compiled code. The
    // first request after a pause pays to load every piece it touches.
    let work: Pin<Box<dyn Future<Output = Result<Response>> + '_>> =
        match (method, parts.as_slice()) {
            (Method::Get, ["v1", "me"]) => return reply(200, &json!({ "email": player.email })),
            (Method::Get, ["v1", "saves"]) => Box::pin(store.list()),
            (method, ["v1", "saves", slot, rest @ ..]) => {
                if !limits::valid_slot_id(slot) {
                    return fail(400, "Bad save id.");
                }
                let number = |text: &str| text.parse::<u32>().ok();
                match (method, rest) {
                    (Method::Put, []) => Box::pin(store.upload(req, &url, slot)),
                    (Method::Delete, []) => Box::pin(store.delete(slot)),
                    (Method::Get, ["file"]) => Box::pin(store.download(slot, None)),
                    (Method::Get, ["copies"]) => Box::pin(store.copies(slot)),
                    (Method::Get, ["copies", revision, "file"]) => match number(revision) {
                        Some(revision) => Box::pin(store.download(slot, Some(revision))),
                        None => return fail(400, "Bad copy number."),
                    },
                    (Method::Post, ["copies", revision, "restore"]) => match number(revision) {
                        Some(revision) => Box::pin(store.restore(&url, slot, revision)),
                        None => return fail(400, "Bad copy number."),
                    },
                    _ => return fail(404, "Not found."),
                }
            }
            _ => return fail(404, "Not found."),
        };
    work.await
}

/// Browsers put the calling page's address in Origin on every change. Another
/// website cannot fake it, so it cannot save or delete in the player's name.
fn from_this_site(req: &Request, url: &Url) -> Result<bool> {
    let ours = url.origin().ascii_serialization();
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
