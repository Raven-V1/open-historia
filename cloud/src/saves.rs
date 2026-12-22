//! Saving, listing, restoring and deleting games.
//!
//! A copy's file is written first, under a random name that is never used
//! again. The database then moves the game to that file only if the game is
//! still at the revision the device last saw. Whoever loses that step deletes
//! only the file it wrote itself, so two devices can never harm each other's.
//! Every query names the owner.

use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::JsValue;
use worker::{
    Bucket, D1Database, D1PreparedStatement, Data, Date, Env, HttpMetadata, Range, Request,
    Response, ResponseBody, Result,
};

use crate::{auth, fail, limits, private_headers, reply};

#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Meta {
    name: Option<Value>,
    country: Option<Value>,
    game_date: Option<Value>,
    round: Option<Value>,
    scenario_name: Option<Value>,
    device: Option<Value>,
}

#[derive(Deserialize)]
struct SaveRow {
    slot_id: String,
    revision: u32,
    file_key: String,
    bytes: u64,
    name: Option<String>,
    country: Option<String>,
    game_date: Option<String>,
    round: Option<i64>,
    scenario_name: Option<String>,
    device: Option<String>,
    created_at: Option<String>,
    updated_at: String,
}

#[derive(Deserialize)]
struct FileKey {
    file_key: String,
}

#[derive(Deserialize)]
struct Copy {
    revision: u32,
    file_key: String,
    saved_at: String,
}

/// What is written beside a file: the game's description, as database values.
struct Details([JsValue; 6]);

pub struct Store {
    db: D1Database,
    files: Bucket,
    owner: String,
}

impl SaveRow {
    fn to_json(&self) -> Value {
        json!({
            "slotId": self.slot_id,
            "revision": self.revision,
            "bytes": self.bytes,
            "name": self.name,
            "country": self.country,
            "gameDate": self.game_date,
            "round": self.round,
            "scenarioName": self.scenario_name,
            "device": self.device,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        })
    }

    fn details(&self) -> Details {
        let text = |value: &Option<String>| value.as_deref().map_or(JsValue::NULL, JsValue::from);
        Details([
            text(&self.name),
            text(&self.country),
            text(&self.game_date),
            self.round
                .map_or(JsValue::NULL, |r| JsValue::from(r as f64)),
            text(&self.scenario_name),
            text(&self.device),
        ])
    }
}

impl Meta {
    fn read(req: &Request) -> Result<Option<Self>> {
        let Some(raw) = req.headers().get("x-cloud-meta")? else {
            return Ok(Some(Self::default()));
        };
        if raw.len() > limits::MAX_META_BYTES {
            return Ok(None);
        }
        let decoded = js_sys::decode_uri_component(&raw).ok().map(String::from);
        Ok(decoded.and_then(|text| serde_json::from_str(&text).ok()))
    }

    fn details(&self) -> Details {
        let text = |value: &Option<Value>, max: usize| {
            let text = value.as_ref().and_then(Value::as_str).unwrap_or("").trim();
            if text.is_empty() {
                return JsValue::NULL;
            }
            JsValue::from(text.chars().take(max).collect::<String>())
        };
        let round = self
            .round
            .as_ref()
            .and_then(Value::as_i64)
            .filter(|r| (0..=1_000_000).contains(r));
        Details([
            text(&self.name, 200),
            text(&self.country, 120),
            text(&self.game_date, 40),
            round.map_or(JsValue::NULL, |r| JsValue::from(r as f64)),
            text(&self.scenario_name, 200),
            text(&self.device, 80),
        ])
    }
}

const COPY_AS_ROW: &str =
    "SELECT slot_id, revision, file_key, bytes, name, country, game_date, round, \
     scenario_name, device, NULL AS created_at, saved_at AS updated_at FROM save_copies \
     WHERE owner = ? AND slot_id = ?";

impl Store {
    pub fn new(env: &Env, owner: String) -> Result<Self> {
        Ok(Self {
            db: env.d1("DB")?,
            files: env.bucket("SAVES")?,
            owner,
        })
    }

    fn query(&self, sql: &str, rest: &[JsValue]) -> Result<D1PreparedStatement> {
        let mut values = vec![JsValue::from(&self.owner)];
        values.extend_from_slice(rest);
        self.db.prepare(sql).bind(&values)
    }

    async fn current(&self, slot: &str) -> Result<Option<SaveRow>> {
        self.query(
            "SELECT * FROM saves WHERE owner = ? AND slot_id = ?",
            &[slot.into()],
        )?
        .first(None)
        .await
    }

    async fn copy(&self, slot: &str, revision: u32) -> Result<Option<SaveRow>> {
        self.query(
            &format!("{COPY_AS_ROW} AND revision = ?"),
            &[slot.into(), revision.into()],
        )?
        .first(None)
        .await
    }

    pub async fn list(&self) -> Result<Response> {
        let rows = self
            .query(
                "SELECT * FROM saves WHERE owner = ? ORDER BY updated_at DESC",
                &[],
            )?
            .all()
            .await?
            .results::<SaveRow>()?;
        reply(
            200,
            &json!({ "saves": rows.iter().map(SaveRow::to_json).collect::<Vec<_>>() }),
        )
    }

    pub async fn copies(&self, slot: &str) -> Result<Response> {
        let rows = self
            .query(
                &format!("{COPY_AS_ROW} ORDER BY revision DESC"),
                &[slot.into()],
            )?
            .all()
            .await?
            .results::<SaveRow>()?;
        if rows.is_empty() {
            return fail(404, "That cloud save no longer exists.");
        }
        reply(
            200,
            &json!({ "copies": rows.iter().map(SaveRow::to_json).collect::<Vec<_>>() }),
        )
    }

    pub async fn download(&self, slot: &str, revision: Option<u32>) -> Result<Response> {
        let row = match revision {
            Some(revision) => self.copy(slot, revision).await?,
            None => self.current(slot).await?,
        };
        let Some(row) = row else {
            return fail(404, "That cloud save no longer exists.");
        };
        let Some(body) = self
            .files
            .get(&row.file_key)
            .execute()
            .await?
            .and_then(|o| o.body().map(|b| b.response_body()))
        else {
            return fail(404, "That cloud save's file is missing.");
        };
        let headers = private_headers("application/zip")?;
        headers.set("content-disposition", "attachment")?;
        headers.set("x-cloud-revision", &row.revision.to_string())?;
        Ok(Response::from_body(body?)?.with_headers(headers))
    }

    pub async fn upload(&self, req: Request, slot: &str) -> Result<Response> {
        let Some(bytes) = req
            .headers()
            .get("content-length")?
            .and_then(|n| n.parse::<u64>().ok())
        else {
            return fail(411, "The upload did not say how large it is.");
        };
        if bytes < 4 {
            return fail(400, "The upload was empty.");
        }
        if bytes > limits::MAX_FILE_BYTES {
            return fail(413, "This save is too large to upload (over 40 MB).");
        }
        let Some(meta) = Meta::read(&req)? else {
            return fail(400, "The save's description could not be read.");
        };
        let current = self.current(slot).await?;
        if let Some(conflict) = conflict(&req, current.as_ref())? {
            return Ok(conflict);
        }
        if let Some(refusal) = self.over_limit(bytes).await? {
            return Ok(refusal);
        }
        let Some(body) = req.inner().body() else {
            return fail(400, "The upload was empty.");
        };

        // Straight from the browser to storage, never held in memory here. The
        // stored file is then checked, and removed if it is not a zip.
        let key = self.new_key(slot)?;
        self.put(&key, Data::ReadableStream(body)).await?;
        if !self.is_zip(&key).await? {
            self.files.delete(&key).await?;
            return fail(400, "That upload is not a game zip.");
        }
        self.commit(slot, current.as_ref(), &key, bytes, meta.details())
            .await
    }

    /// Puts an older copy back on top as a new revision. Nothing is removed.
    pub async fn restore(&self, req: &Request, slot: &str, revision: u32) -> Result<Response> {
        let (Some(current), Some(old)) =
            (self.current(slot).await?, self.copy(slot, revision).await?)
        else {
            return fail(404, "That copy no longer exists.");
        };
        if let Some(conflict) = conflict(req, Some(&current))? {
            return Ok(conflict);
        }
        if let Some(refusal) = self.over_limit(old.bytes).await? {
            return Ok(refusal);
        }
        let Some(object) = self.files.get(&old.file_key).execute().await? else {
            return fail(404, "That copy's file is missing.");
        };
        let Some(body) = object.body() else {
            return fail(404, "That copy's file is missing.");
        };
        let key = self.new_key(slot)?;
        let ResponseBody::Stream(stream) = body.response_body()? else {
            return fail(404, "That copy's file is missing.");
        };
        self.put(&key, Data::ReadableStream(stream)).await?;
        self.commit(slot, Some(&current), &key, old.bytes, old.details())
            .await
    }

    /// Deletes a game and every copy of it. The rows go first: if a file then
    /// fails to delete, it is only wasted space, never a listing without a file.
    pub async fn delete(&self, slot: &str) -> Result<Response> {
        let gone = self
            .db
            .batch(vec![
                self.query(
                    "DELETE FROM save_copies WHERE owner = ? AND slot_id = ? RETURNING file_key",
                    &[slot.into()],
                )?,
                self.query(
                    "DELETE FROM saves WHERE owner = ? AND slot_id = ? RETURNING file_key",
                    &[slot.into()],
                )?,
            ])
            .await?;
        let files = match gone.first() {
            Some(result) => result.results::<FileKey>()?,
            None => Vec::new(),
        };
        self.remove_files(files.into_iter().map(|f| f.file_key).collect())
            .await;
        reply(
            200,
            &json!({ "deleted": gone.get(1).is_some_and(|r| r.results::<FileKey>().is_ok_and(|f| !f.is_empty())) }),
        )
    }

    // ------------------------------------------------------------- the parts

    fn new_key(&self, slot: &str) -> Result<String> {
        Ok(format!(
            "saves/{}/{slot}/{}.zip",
            self.owner.replace(':', "-"),
            auth::random_id()?
        ))
    }

    async fn put(&self, key: &str, data: Data) -> Result<()> {
        let kind = HttpMetadata {
            content_type: Some("application/zip".into()),
            ..HttpMetadata::default()
        };
        self.files
            .put(key, data)
            .http_metadata(kind)
            .execute()
            .await?;
        Ok(())
    }

    async fn is_zip(&self, key: &str) -> Result<bool> {
        let start = Range::OffsetWithLength {
            offset: 0,
            length: 4,
        };
        let Some(object) = self.files.get(key).range(start).execute().await? else {
            return Ok(false);
        };
        let Some(body) = object.body() else {
            return Ok(false);
        };
        Ok(body.bytes().await? == *b"PK\x03\x04")
    }

    /// Counts this upload against the day, and checks the total storage.
    async fn over_limit(&self, bytes: u64) -> Result<Option<Response>> {
        let stored = self
            .db
            .prepare("SELECT COALESCE(SUM(bytes), 0) AS total FROM save_copies")
            .first::<f64>(Some("total"))
            .await?
            .unwrap_or(0.0);
        if stored as u64 + bytes > limits::MAX_TOTAL_BYTES {
            return fail(
                507,
                "Cloud storage is full. Delete a cloud game to make room.",
            )
            .map(Some);
        }
        let today = now().get(..10).unwrap_or_default().to_owned();
        let counted = self
            .query(
                "INSERT INTO upload_days (owner, day, uploads) VALUES (?, ?, 1) \
                 ON CONFLICT (owner, day) DO UPDATE SET uploads = uploads + 1 WHERE uploads < ? \
                 RETURNING uploads",
                &[today.into(), limits::MAX_UPLOADS_A_DAY.into()],
            )?
            .first::<u32>(Some("uploads"))
            .await?;
        if counted.is_none() {
            return fail(
                429,
                "Too many cloud saves today. The game is still saved on this device.",
            )
            .map(Some);
        }
        Ok(None)
    }

    /// Moves the game to the new file, if nobody saved in between.
    async fn commit(
        &self,
        slot: &str,
        current: Option<&SaveRow>,
        key: &str,
        bytes: u64,
        details: Details,
    ) -> Result<Response> {
        let now = now();
        let mut values = vec![JsValue::from(key), JsValue::from(bytes as f64)];
        values.extend(details.0);
        values.push(now.as_str().into());

        let claim = match current {
            Some(current) => {
                values.extend([JsValue::from(&self.owner), slot.into(), current.revision.into()]);
                self.db.prepare(
                    "UPDATE saves SET revision = revision + 1, file_key = ?, bytes = ?, name = ?, country = ?, \
                     game_date = ?, round = ?, scenario_name = ?, device = ?, updated_at = ? \
                     WHERE owner = ? AND slot_id = ? AND revision = ?",
                )
            }
            None => {
                values.extend([now.as_str().into(), JsValue::from(&self.owner), slot.into()]);
                self.db.prepare(
                    "INSERT INTO saves (file_key, bytes, name, country, game_date, round, scenario_name, device, \
                     updated_at, created_at, owner, slot_id, revision) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT (owner, slot_id) DO NOTHING",
                )
            }
        }
        .bind(&values)?;
        // Same transaction: a copy is recorded only if the claim above took this file.
        let record = self.query(
            "INSERT INTO save_copies (owner, slot_id, revision, file_key, bytes, name, country, game_date, round, \
             scenario_name, device, saved_at) \
             SELECT owner, slot_id, revision, file_key, bytes, name, country, game_date, round, scenario_name, \
             device, updated_at FROM saves WHERE owner = ? AND slot_id = ? AND file_key = ?",
            &[slot.into(), key.into()],
        )?;
        self.db.batch(vec![claim, record]).await?;

        let latest = self.copy_by_key(slot, key).await?;
        let Some(saved) = latest else {
            self.files.delete(key).await?;
            let winner = self.current(slot).await?;
            return conflict_reply(
                "Another device saved this game at the same moment.",
                winner.as_ref(),
            );
        };
        // The save itself is done; failing to tidy up must not report it as failed.
        if let Err(error) = self.drop_old_copies(slot).await {
            worker::console_error!("cloud: old copies not removed: {error}");
        }
        reply(
            if current.is_some() { 200 } else { 201 },
            &json!({ "save": saved.to_json() }),
        )
    }

    async fn copy_by_key(&self, slot: &str, key: &str) -> Result<Option<SaveRow>> {
        self.query(
            &format!("{COPY_AS_ROW} AND file_key = ?"),
            &[slot.into(), key.into()],
        )?
        .first(None)
        .await
    }

    async fn drop_old_copies(&self, slot: &str) -> Result<()> {
        let copies = self
            .query(
                "SELECT revision, file_key, saved_at FROM save_copies WHERE owner = ? AND slot_id = ? \
                 ORDER BY revision DESC",
                &[slot.into()],
            )?
            .all()
            .await?
            .results::<Copy>()?;
        let ages: Vec<_> = copies
            .iter()
            .map(|c| (c.revision, c.saved_at.clone()))
            .collect();
        let drop = limits::copies_to_drop(&ages);
        let mut files = Vec::new();
        for copy in copies.into_iter().filter(|c| drop.contains(&c.revision)) {
            self.query(
                "DELETE FROM save_copies WHERE owner = ? AND slot_id = ? AND revision = ?",
                &[slot.into(), copy.revision.into()],
            )?
            .run()
            .await?;
            files.push(copy.file_key);
        }
        self.remove_files(files).await;
        Ok(())
    }

    async fn remove_files(&self, keys: Vec<String>) {
        if keys.is_empty() {
            return;
        }
        if let Err(error) = self.files.delete_multiple(keys).await {
            worker::console_error!("cloud: files not removed: {error}");
        }
    }
}

/// Refuses a change made from an older revision than the cloud has, unless the
/// player was asked and chose to replace it (force). The replaced copy is kept
/// among the older ones either way.
fn conflict(req: &Request, current: Option<&SaveRow>) -> Result<Option<Response>> {
    let Some(current) = current else {
        return Ok(None);
    };
    let url = req.url()?;
    let value = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    let base = value("baseRevision").and_then(|text| text.parse::<u32>().ok());
    if value("force").as_deref() == Some("1") || base == Some(current.revision) {
        return Ok(None);
    }
    conflict_reply(
        "The cloud copy was saved from another device since this one last saw it.",
        Some(current),
    )
    .map(Some)
}

fn conflict_reply(message: &str, save: Option<&SaveRow>) -> Result<Response> {
    reply(
        409,
        &json!({ "error": message, "save": save.map(SaveRow::to_json) }),
    )
}

fn now() -> String {
    js_sys::Date::new(&JsValue::from(Date::now().as_millis() as f64))
        .to_iso_string()
        .into()
}
