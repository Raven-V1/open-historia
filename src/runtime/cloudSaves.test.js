import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const memory = new Map();
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
};

const {
  checkCloudSaves,
  cloudGameToContinue,
  deleteCloudSave,
  describeDevice,
  downloadCloudSave,
  hasUnsyncedProgress,
  localGameForSlot,
  noteGameChange,
  readCloudLinks,
  setCloudLink,
  getCloudState,
} = await import("./cloudSaves.js");

beforeEach(() => memory.clear());

test("devices are named from the user agent", () => {
  assert.equal(describeDevice("Mozilla/5.0 (Linux; Android 14; Pixel 8)"), "Android");
  assert.equal(describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"), "iPhone or iPad");
  assert.equal(describeDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "Windows");
  assert.equal(describeDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)"), "Mac");
  assert.equal(describeDevice("Mozilla/5.0 (X11; Linux x86_64)"), "Linux");
  assert.equal(describeDevice(""), "Browser");
});

test("unsynced progress is a later round, or the same round on another date", () => {
  const link = { syncedRound: 5, syncedDate: "1860-01-01" };
  assert.equal(hasUnsyncedProgress({ round: 5, gameDate: "1860-01-01" }, link), false);
  assert.equal(hasUnsyncedProgress({ round: 6, gameDate: "1860-04-01" }, link), true);
  assert.equal(hasUnsyncedProgress({ round: 5, gameDate: "1860-02-01" }, link), true);
  assert.equal(hasUnsyncedProgress({ round: 4, gameDate: "1859-10-01" }, link), false);
  // The library's cards name the date currentDate; an unknown date on either side is no evidence.
  assert.equal(hasUnsyncedProgress({ round: 5, currentDate: "1860-02-01" }, link), true);
  assert.equal(hasUnsyncedProgress({ round: 5, currentDate: "1860-01-01" }, link), false);
  assert.equal(hasUnsyncedProgress({ round: 5, currentDate: "1860-02-01" }, { syncedRound: 5, syncedDate: "" }), false);
  assert.equal(hasUnsyncedProgress({ round: 5, gameDate: "1860-01-01" }, { ...link, dirty: true }), true);
  assert.equal(hasUnsyncedProgress(null, link), false);
  assert.equal(hasUnsyncedProgress({ round: 9 }, null), false);
});

test("links are kept per local game and found by their cloud slot", () => {
  setCloudLink("mexico-1857", { slotId: "slot-1", revision: 2, syncedRound: 10 });
  setCloudLink("other", { slotId: "slot-2", revision: 1, syncedRound: 1 });
  assert.equal(localGameForSlot("slot-1"), "mexico-1857");
  assert.equal(localGameForSlot("missing"), null);
  assert.equal(getCloudState().links["other"].slotId, "slot-2");

  setCloudLink("mexico-1857", null);
  assert.deepEqual(Object.keys(readCloudLinks()), ["other"]);
});

test("a corrupt link record reads as none", () => {
  memory.set("oh-cloud-links-v1", "{not json");
  assert.deepEqual(readCloudLinks(), {});
  memory.set("oh-cloud-links-v1", "[1,2]");
  assert.deepEqual(readCloudLinks(), {});
});

test("the game to continue is the newest cloud game this device does not have as it stands", () => {
  const saves = [{ slotId: "slot-new", revision: 3 }, { slotId: "slot-old", revision: 9 }];
  assert.equal(cloudGameToContinue({ saves: [], links: {} }), null);
  assert.equal(cloudGameToContinue({ saves, links: {} }), saves[0]);
  assert.equal(cloudGameToContinue({ saves, links: { a: { slotId: "slot-new", revision: 2 } } }), saves[0]);
  assert.equal(cloudGameToContinue({ saves, links: { a: { slotId: "slot-new", revision: 3 } } }), null);
});

test("nothing is noted where the site keeps no cloud saves", async () => {
  globalThis.fetch = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
  setCloudLink("g", { slotId: "slot-1", revision: 1, syncedRound: 1 });
  assert.equal(await checkCloudSaves(), false);
  noteGameChange("g", { round: 2, gameDate: "" });
  assert.equal(readCloudLinks().g.dirty, undefined);
});

test("signed out, down and refused answers are told apart", async () => {
  const outcome = (answer) => {
    globalThis.fetch = answer;
    return downloadCloudSave("slot-1").then(() => null, (error) => error);
  };
  const signedOut = await outcome(async () => new Response("{}", { status: 401 }));
  assert.match(signedOut.message, /Reload the page to sign in/);
  assert.equal(signedOut.retry, false);
  assert.equal((await outcome(async () => { throw new TypeError("offline"); })).retry, true);
  assert.equal((await outcome(async () => new Response("{}", { status: 500 }))).retry, true);
  const full = await outcome(async () => Response.json({ error: "Cloud storage is full." }, { status: 507 }));
  assert.deepEqual([full.message, full.retry], ["Cloud storage is full.", false]);
});

test("deleting a cloud save keeps the game off the cloud until it is saved there again", async () => {
  globalThis.fetch = async (_url, init) => Response.json(init.method === "DELETE" ? { deleted: true } : { saves: [] });
  setCloudLink("g", { slotId: "slot-1", revision: 4 });
  await deleteCloudSave("slot-1");
  const link = readCloudLinks().g;
  assert.equal(link.paused, true);
  assert.notEqual(link.slotId, "slot-1");
});
