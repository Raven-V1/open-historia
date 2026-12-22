// Cloud saves: a game's export zip kept in the website's own cloud storage
// (cloud/, a small Rust service: a file per copy, a database listing them), so a campaign
// started on one device can be carried on from another.
//
// Nothing here replaces the library: games still live in this browser's store,
// and a cloud save is the very zip Export makes (runtime/gameZip.js), opened on
// another device the way Import opens one. Only a site that answers /cloud/v1/me
// offers it; everywhere else (the desktop app, a site without the Worker) the
// probe fails and no cloud control is shown.
//
// The open game saves itself after every turn. Which local game belongs to which
// cloud save is kept on this device (localStorage, LINKS_KEY):
// { [localGameId]: { slotId, revision, syncedRound, syncedDate, dirty?, paused?,
// conflict? } }. The revision is the one this device last uploaded or opened; an
// upload names it, and the service refuses one made from an older revision
// (409), so a phone that fell behind cannot silently overwrite the laptop's
// newer turns. `dirty` is a change not uploaded yet, `paused` a game whose cloud
// save the player deleted: it stays off the cloud until they save it there again.
import { useSyncExternalStore } from "react";
import { buildGameZipBlob } from "./gameZip.js";
import { getLibraryState } from "./library.js";

const API = "/cloud/v1";
const LINKS_KEY = "oh-cloud-links-v1";
const DEVICE_KEY = "oh-cloud-device-v1";

// How long the game must be quiet before it is packed, so the zip is never built
// in the middle of a turn being written. Talk (chats, the advisor, planned
// actions) between turns is saved too, but not after every line.
export const TURN_QUIET_MS = 8_000;
export const TALK_QUIET_MS = 120_000;
// A save that failed on the way is tried again after these waits, then at the last one.
export const RETRY_MS = [30_000, 120_000, 300_000, 600_000];

// ------------------------------------------------------------- local records

const storage = () => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

export const readCloudLinks = () => {
  try {
    const parsed = JSON.parse(storage()?.getItem(LINKS_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const writeCloudLinks = (links) => {
  try {
    storage()?.setItem(LINKS_KEY, JSON.stringify(links));
  } catch {
    /* storage full or blocked: the link is lost, the cloud save is not */
  }
  publish();
};

export const setCloudLink = (gameId, link) => {
  const links = readCloudLinks();
  if (link) links[gameId] = link;
  else delete links[gameId];
  writeCloudLinks(links);
};

export const localGameForSlot = (slotId, links = readCloudLinks()) =>
  Object.keys(links).find((gameId) => links[gameId]?.slotId === slotId) ?? null;

// A short name for this device, shown on each cloud save ("saved from Android").
export const describeDevice = (userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent) => {
  const ua = String(userAgent);
  if (/Android/i.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iPhone or iPad";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac";
  if (/CrOS/i.test(ua)) return "Chromebook";
  if (/Linux/i.test(ua)) return "Linux";
  return "Browser";
};

export const deviceName = () => storage()?.getItem(DEVICE_KEY) || describeDevice();

// Whether the local game has turns the cloud copy it is linked to does not.
export const hasUnsyncedProgress = (game, link) => {
  if (!game || !link) return false;
  if (link.dirty) return true;
  const round = Number(game.round) || 1;
  const synced = Number(link.syncedRound) || 1;
  const date = String(game.currentDate ?? game.gameDate ?? "");
  const syncedDate = String(link.syncedDate || "");
  return round > synced || (round === synced && Boolean(date) && Boolean(syncedDate) && date !== syncedDate);
};

// ------------------------------------------------------------------- state

// `auto` is how the open game's own saving stands, for the note in the game:
// null, or { gameId, status: "saved" | "waiting" | "conflict", at?, message? }.
let state = { checked: false, enabled: false, email: "", saves: [], error: "", working: "", auto: null };
let links = readCloudLinks();
const listeners = new Set();
const snapshot = () => ({ ...state, links });
let current = snapshot();

function publish() {
  links = readCloudLinks();
  current = snapshot();
  for (const listener of listeners) listener();
}

const setState = (patch) => {
  state = { ...state, ...patch };
  publish();
};

export const getCloudState = () => current;
export const subscribeCloudState = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useCloudSaves = () => useSyncExternalStore(subscribeCloudState, getCloudState, getCloudState);

// ------------------------------------------------------------------ requests

const readError = async (response) => {
  try {
    const body = await response.json();
    return body?.error || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
};

// `retry` tells a passing failure (no connection, the service down) from one that
// trying again cannot fix (too large, too many today, signed out).
const cloudError = (message, retry) => Object.assign(new Error(message), { retry });

const cloudFetch = async (path, init) => {
  let response;
  try {
    response = await fetch(`${API}${path}`, { credentials: "same-origin", cache: "no-store", redirect: "manual", ...init });
  } catch {
    throw cloudError("The cloud could not be reached.", true);
  }
  // Signed out, the site answers with the login page's address instead.
  if (response.type === "opaqueredirect" || response.status === 401) {
    throw cloudError("Your sign-in has run out. Reload the page to sign in again.", false);
  }
  return response;
};

const failed = async (response) => cloudError(await readError(response), response.status >= 500 && response.status !== 507);

let probe = null;
// Once a page: does this site keep cloud saves, and who is signed in?
export const checkCloudSaves = () => {
  probe ??= (async () => {
    try {
      const response = await cloudFetch("/me");
      const type = response.headers.get("content-type") || "";
      if (!response.ok || !type.includes("application/json")) {
        setState({ checked: true, enabled: false });
        return false;
      }
      const { email = "" } = await response.json();
      setState({ checked: true, enabled: true, email });
      await refreshCloudSaves();
      return true;
    } catch {
      setState({ checked: true, enabled: false });
      return false;
    }
  })();
  return probe;
};

export const refreshCloudSaves = async () => {
  try {
    const response = await cloudFetch("/saves");
    if (!response.ok) throw await failed(response);
    const { saves = [] } = await response.json();
    setState({ saves, error: "" });
    return saves;
  } catch (error) {
    setState({ error: error.message });
    return state.saves;
  }
};

const newSlotId = () => crypto.randomUUID();

// One upload at a time, in every tab of this browser: a second one started
// beside it would name the old revision and be told another device was first.
let line = Promise.resolve();
const oneAtATime = (task) => {
  if (typeof navigator !== "undefined" && navigator.locks) return navigator.locks.request("oh-cloud-upload", task);
  const turn = line.then(task);
  line = turn.catch(() => {});
  return turn;
};

// Each game's last known round and date: the library's own list lags behind.
const lives = new Map();

// Uploads `game` (a library card entry) as its cloud save's next revision.
// Resolves to { save } on success, { conflict: save } when another device has
// saved to it since this one last saw it (retry with force to overwrite), or
// throws with something a player can read.
export const uploadGameToCloud = (game, options) => oneAtATime(() => upload(game, options));

const upload = async (game, { force = false, live = lives.get(game.id) ?? null } = {}) => {
  const link = readCloudLinks()[game.id] ?? null;
  const slotId = link?.slotId ?? newSlotId();
  const seen = changesOf(game.id);
  setState({ working: game.id });
  try {
    // The map always travels when no other device could fetch it: a cloud save
    // the other device cannot open is no save at all.
    const result = await buildGameZipBlob(game.id, { confirmCarryingScenario: () => true });
    if (!result?.blob) throw new Error("This game could not be packed for the cloud.");

    const round = Number(live?.round ?? game.round) || 1;
    const gameDate = String(live?.gameDate ?? game.currentDate ?? game.gameDate ?? "");
    const meta = {
      name: game.name,
      country: game.country,
      gameDate,
      round,
      scenarioName: game.scenarioName,
      device: deviceName(),
    };
    const query = new URLSearchParams();
    if (link?.revision) query.set("baseRevision", String(link.revision));
    if (force) query.set("force", "1");
    const response = await cloudFetch(`/saves/${encodeURIComponent(slotId)}?${query}`, {
      method: "PUT",
      body: result.blob,
      headers: {
        "content-type": "application/zip",
        "x-cloud-meta": encodeURIComponent(JSON.stringify(meta)),
      },
    });
    if (response.status === 409) {
      const body = await response.json().catch(() => ({}));
      setCloudLink(game.id, { ...(link ?? { slotId }), dirty: true, conflict: body.save ?? { updatedAt: "" } });
      return { conflict: body.save ?? null };
    }
    if (!response.ok) throw await failed(response);

    const { save } = await response.json();
    // Something said or done while this was uploading is still to be saved.
    const dirty = changesOf(game.id) !== seen;
    setCloudLink(game.id, { slotId, revision: save.revision, syncedRound: round, syncedDate: gameDate, ...(dirty ? { dirty } : {}) });
    await refreshCloudSaves();
    return { save, oversizeScenario: result.oversizeScenario ?? null };
  } finally {
    setState({ working: "" });
  }
};

// The newest copy's bytes and which revision they are: another device may have
// saved since the list was read.
export const downloadCloudSave = async (slotId) => {
  const response = await cloudFetch(`/saves/${encodeURIComponent(slotId)}/file`);
  if (!response.ok) throw await failed(response);
  return { buffer: await response.arrayBuffer(), revision: Number(response.headers.get("x-cloud-revision")) || 0 };
};

export const listCloudCopies = async (slotId) => {
  const response = await cloudFetch(`/saves/${encodeURIComponent(slotId)}/copies`);
  if (!response.ok) throw await failed(response);
  return (await response.json()).copies ?? [];
};

// Puts an older copy back on top. The one it replaces stays among the older ones.
export const restoreCloudCopy = async (save, revision) => {
  const response = await cloudFetch(
    `/saves/${encodeURIComponent(save.slotId)}/copies/${revision}/restore?baseRevision=${save.revision}`,
    { method: "POST" },
  );
  if (!response.ok) throw await failed(response);
  const restored = (await response.json()).save;
  await refreshCloudSaves();
  return restored;
};

// The newest cloud game this device does not have as it stands there: not here
// at all, or saved again from another device since.
export const cloudGameToContinue = ({ saves, links: known }) => {
  const newest = saves[0];
  if (!newest) return null;
  const gameId = localGameForSlot(newest.slotId, known);
  return gameId && known[gameId].revision === newest.revision ? null : newest;
};

export const deleteCloudSave = async (slotId) => {
  const response = await cloudFetch(`/saves/${encodeURIComponent(slotId)}`, { method: "DELETE" });
  if (!response.ok) throw await failed(response);
  const all = readCloudLinks();
  for (const gameId of Object.keys(all)) {
    if (all[gameId]?.slotId === slotId) all[gameId] = { slotId: newSlotId(), revision: 0, paused: true };
  }
  writeCloudLinks(all);
  await refreshCloudSaves();
};

// ----------------------------------------------------------------- auto save

const TALK = new Set(["chat", "advisor", "actions"]);
const changeCounts = new Map();
function changesOf(gameId) {
  return changeCounts.get(gameId) ?? 0;
}

// The game waiting to be saved: { gameId, turn, due } and its timer.
let waiting = null;
let timer = null;
let failures = 0;
let running = false;
let started = false;

const setAuto = (auto) => setState({ auto });

const wait = (ms) => {
  clearTimeout(timer);
  timer = setTimeout(() => void saveWaitingGame(), ms);
  timer.unref?.();
};

// Exported for the tests, which do not wait for the timers.
export const saveWaitingGame = async () => {
  if (!waiting || running || !state.enabled) return;
  const { gameId } = waiting;
  const entry = (getLibraryState()?.games ?? []).find((game) => game.id === gameId);
  const link = readCloudLinks()[gameId];
  if (!entry || link?.paused || link?.conflict) {
    waiting = null;
    return;
  }
  running = true;
  const seen = changesOf(gameId);
  try {
    const { conflict } = await uploadGameToCloud(entry);
    failures = 0;
    if (conflict !== undefined) {
      setAuto({ gameId, status: "conflict" });
    } else {
      setAuto({ gameId, status: "saved", at: Date.now() });
    }
    if (waiting?.gameId === gameId && changesOf(gameId) === seen) waiting = null;
  } catch (error) {
    // An error from packing the game has no `retry`: the next change tries again.
    if (!error.retry && waiting?.gameId === gameId && changesOf(gameId) === seen) waiting = null;
    setAuto({ gameId, status: "waiting", message: error.message });
    if (error.retry) {
      wait(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]);
      failures += 1;
    }
  } finally {
    running = false;
  }
  // Another change came in while this one was uploading.
  if (waiting && (waiting.gameId !== gameId || changesOf(gameId) !== seen)) wait(TURN_QUIET_MS);
};

// The open game changed: a turn (`live` has its round and date) or talk.
export const noteGameChange = (gameId, live = null) => {
  if (!gameId || !state.enabled) return;
  if (live) lives.set(gameId, live);
  const link = readCloudLinks()[gameId];
  if (link?.paused) return;
  // A game never saved before is not worth a cloud save until a turn is played.
  if (!link && !(Number(live?.round) > 1)) return;
  if (live && link && !link.dirty && !hasUnsyncedProgress(live, link)) return;

  changeCounts.set(gameId, changesOf(gameId) + 1);
  if (link && !link.dirty) setCloudLink(gameId, { ...link, dirty: true });
  if (link?.conflict) {
    setAuto({ gameId, status: "conflict" });
    return;
  }
  if (waiting && waiting.gameId !== gameId) void saveWaitingGame();
  const due = Date.now() + (live ? TURN_QUIET_MS : TALK_QUIET_MS);
  const turnWaiting = waiting?.gameId === gameId && waiting.turn;
  waiting = {
    gameId,
    turn: Boolean(live) || Boolean(turnWaiting),
    // Talk never puts off a turn that is waiting, nor itself for ever.
    due: live || waiting?.gameId !== gameId ? due : waiting.due,
  };
  wait(Math.max(0, waiting.due - Date.now()));
};

// Every turn writes game.json and every line of talk its own file; the runtime
// announces both. A change left unsaved when the page was last closed goes now.
export const startCloudAutoSave = () => {
  if (started || typeof window === "undefined") return;
  started = true;
  const openGame = () => getLibraryState()?.activeGameId || "";
  window.addEventListener("oh:game-updated", (event) => {
    const game = event?.detail?.game;
    if (game && typeof game === "object") noteGameChange(openGame(), { round: game.round, gameDate: game.gameDate });
  });
  window.addEventListener("oh:runtime-json-updated", (event) => {
    if (TALK.has(event?.detail?.key)) noteGameChange(openGame());
  });
  window.addEventListener("online", () => { if (waiting) wait(0); });
  document.addEventListener("visibilitychange", () => {
    // Leaving the page: save now what was waiting for quiet. Coming back: see
    // what another device saved meanwhile.
    if (document.visibilityState === "hidden") {
      if (waiting) wait(0);
    } else {
      void refreshCloudSaves();
    }
  });
  const left = openGame();
  if (readCloudLinks()[left]?.dirty) noteGameChange(left);
};
