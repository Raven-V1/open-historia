import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { SITE, claims, start, strangerKeys, token, zip } from "./harness.js";

const SLOT = "game-0001";
const save = `/cloud/v1/saves/${SLOT}`;
let cloud;

before(async () => { cloud = await start(); });
after(() => cloud.stop());
beforeEach(async () => {
  await cloud.db.batch(["saves", "save_copies", "upload_days"].map((t) => cloud.db.prepare(`DELETE FROM ${t}`)));
  for (const key of await cloud.keys()) await cloud.files.delete(key);
});

const upload = (options = {}, query = "") => cloud.call("PUT", `${save}${query}`, { body: zip(), ...options });
const bytesOf = async (response) => Buffer.from(await response.arrayBuffer());

// Every private address, for reads and for changes.
const PRIVATE = [
  ["GET", "/cloud/v1/me"],
  ["GET", "/cloud/v1/saves"],
  ["PUT", save],
  ["DELETE", save],
  ["GET", `${save}/file`],
  ["GET", `${save}/copies`],
  ["GET", `${save}/copies/1/file`],
  ["POST", `${save}/copies/1/restore`],
  ["GET", "/cloud"],
  ["GET", "/cloud/anything"],
];

test("the static site is passed through", async () => {
  assert.equal(await (await cloud.call("GET", "/", { auth: null })).text(), "the static site");
  assert.equal(await (await cloud.call("GET", "/cloudy", { auth: null })).text(), "the static site");
});

test("signed out, every private address refuses, for reads and changes", async () => {
  await upload();
  for (const [method, address] of PRIVATE) {
    const response = await cloud.call(method, address, { auth: null, body: method === "PUT" ? zip() : undefined });
    assert.equal(response.status, 401, `${method} ${address}`);
  }
  assert.equal((await cloud.keys()).length, 1);
});

test("expired, altered and foreign sign-ins are refused everywhere", async () => {
  await upload();
  const now = Math.floor(Date.now() / 1000);
  const good = await token();
  const [head, , signature] = good.split(".");
  const other = Buffer.from(JSON.stringify(claims("bek@example.com"))).toString("base64url");
  const bad = {
    expired: await token(claims(undefined, { exp: now - 1 })),
    "not yet valid": await token(claims(undefined, { nbf: now + 600 })),
    "no expiry": await token(claims(undefined, { exp: undefined })),
    "another app": await token(claims(undefined, { aud: ["another-app"] })),
    "another team": await token(claims(undefined, { iss: "https://evil.cloudflareaccess.com" })),
    "no email": await token(claims(undefined, { email: undefined })),
    "another key": await token(claims(), { keys: strangerKeys }),
    "unknown key id": await token(claims(), { header: { alg: "RS256", kid: "k2" } }),
    "changed person": `${head}.${other}.${signature}`,
    "alg none": await token(claims(), { header: { alg: "none", kid: "k1" } }),
    "no signature": good.slice(0, good.lastIndexOf(".") + 1),
    "extra part": `${good}.x`,
    garbage: "a.b.c",
    huge: "a".repeat(17_000),
  };
  for (const [name, auth] of Object.entries(bad)) {
    for (const [method, address] of PRIVATE) {
      const response = await cloud.call(method, address, { auth, body: method === "PUT" ? zip() : undefined });
      assert.equal(response.status, 401, `${name}: ${method} ${address}`);
    }
  }
  assert.ok(cloud.certRequests() < 5, "made-up key ids must not cause a request each");
  assert.equal((await cloud.keys()).length, 1);
});

test("a change sent from another website is refused", async () => {
  for (const origin of ["https://evil.example", "null", ""]) {
    for (const method of ["PUT", "DELETE"]) {
      const response = await cloud.call(method, save, { headers: { origin }, body: method === "PUT" ? zip() : undefined });
      assert.equal(response.status, 403, `${method} from "${origin}"`);
    }
  }
});

test("private answers are never cached and carry the security headers", async () => {
  await upload();
  for (const [address, auth] of [["/cloud/v1/me"], ["/cloud/v1/saves"], [`${save}/file`], ["/cloud/v1/me", null]]) {
    const { headers } = await cloud.call("GET", address, { auth });
    assert.equal(headers.get("cache-control"), "no-store");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.match(headers.get("content-security-policy"), /default-src 'none'/);
  }
});

test("me: the email, in lower case", async () => {
  assert.deepEqual(await (await cloud.call("GET", "/cloud/v1/me", { as: "Ana@Example.com" })).json(), { email: "ana@example.com" });
});

test("upload, list, download, delete", async () => {
  const meta = { name: "México 2016", country: "Mexico", gameDate: "2016-02-01", round: 4, device: "Android" };
  const body = zip(5000, 7);
  const made = await upload({ body, meta });
  assert.equal(made.status, 201);
  const { save: first } = await made.json();
  assert.equal(first.revision, 1);

  const { saves } = await (await cloud.call("GET", "/cloud/v1/saves")).json();
  assert.equal(saves.length, 1);
  const { name, country, gameDate, round, device, bytes } = saves[0];
  assert.deepEqual({ name, country, gameDate, round, device, bytes }, { ...meta, bytes: 5000 });
  assert.ok(!JSON.stringify(saves).includes("file_key") && !JSON.stringify(saves).includes("v1:"), "no internal ids");

  const file = await cloud.call("GET", `${save}/file`);
  assert.equal(file.headers.get("x-cloud-revision"), "1");
  assert.ok((await bytesOf(file)).equals(body));

  assert.deepEqual(await (await cloud.call("DELETE", save)).json(), { deleted: true });
  assert.equal((await cloud.call("GET", `${save}/file`)).status, 404);
  assert.deepEqual(await cloud.keys(), []);
  assert.deepEqual(await (await cloud.call("DELETE", save)).json(), { deleted: false });
});

test("the email is not in the database or in file names", async () => {
  await upload();
  const rows = JSON.stringify((await cloud.db.prepare("SELECT * FROM saves").all()).results);
  assert.ok(!rows.includes("ana@") && !(await cloud.keys()).join().includes("ana@"));
  assert.match(rows, /"owner":"v1:[0-9a-f]{64}"/);
});

test("a second person cannot see, open, change or delete the first person's save", async () => {
  const mine = zip(100, 1);
  await upload({ body: mine });
  const as = "bek@example.com";
  assert.deepEqual(await (await cloud.call("GET", "/cloud/v1/saves", { as })).json(), { saves: [] });
  assert.equal((await cloud.call("GET", `${save}/file`, { as })).status, 404);
  assert.equal((await cloud.call("GET", `${save}/copies`, { as })).status, 404);
  assert.equal((await cloud.call("GET", `${save}/copies/1/file`, { as })).status, 404);
  assert.equal((await cloud.call("POST", `${save}/copies/1/restore?force=1`, { as })).status, 404);
  assert.deepEqual(await (await cloud.call("DELETE", save, { as })).json(), { deleted: false });
  // The same id under another person is simply another game.
  assert.equal((await upload({ as, body: zip(100, 2) }, "?force=1")).status, 201);
  assert.ok((await bytesOf(await cloud.call("GET", `${save}/file`))).equals(mine));
});

test("a device that fell behind is told, and nothing is replaced until it says so", async () => {
  await upload({ body: zip(64, 1) });
  assert.equal((await upload({ body: zip(64, 2) }, "?baseRevision=1")).status, 200);
  for (const query of ["", "?baseRevision=1", "?baseRevision=x", "?baseRevision=9"]) {
    const late = await upload({ body: zip(64, 3) }, query);
    assert.equal(late.status, 409, query);
    assert.equal((await late.json()).save.revision, 2);
  }
  assert.equal((await upload({ body: zip(64, 3) }, "?baseRevision=1&force=1")).status, 200);
  // Even then the replaced copy is still there.
  assert.ok((await bytesOf(await cloud.call("GET", `${save}/copies/2/file`))).equals(zip(64, 2)));
  assert.equal((await cloud.keys()).length, 3);
});

test("devices saving at the same moment lose nothing", async () => {
  for (let round = 0; round < 15; round += 1) {
    const { saves } = await (await cloud.call("GET", "/cloud/v1/saves")).json();
    const base = saves[0]?.revision ?? 0;
    const bodies = [1, 2, 3, 4].map((n) => zip(2000 + n, round * 4 + n));
    const answers = await Promise.all(bodies.map((body) => upload({ body }, `?baseRevision=${base}`)));
    const won = answers.map((a) => a.status).flatMap((status, i) => (status < 300 ? [i] : []));
    assert.equal(won.length, 1, answers.map((a) => a.status).join());
    assert.ok(answers.every((a) => a.status < 300 || a.status === 409));
    const now = await cloud.call("GET", `${save}/file`);
    assert.ok((await bytesOf(now)).equals(bodies[won[0]]), "the winner's file is intact");
  }
  const { results } = await cloud.db.prepare("SELECT file_key FROM save_copies").all();
  assert.deepEqual((await cloud.keys()).sort(), results.map((r) => r.file_key).sort(), "no file lost, none left over");
});

test("older copies: listed, opened, restored on top, and tidied to ten", async () => {
  for (let n = 1; n <= 12; n += 1) await upload({ body: zip(64, n), meta: { round: n } }, `?baseRevision=${n - 1}`);
  const list = async () => (await (await cloud.call("GET", `${save}/copies`)).json()).copies;
  assert.deepEqual((await list()).map((c) => c.revision), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  assert.equal((await cloud.keys()).length, 10);

  assert.equal((await cloud.call("POST", `${save}/copies/5/restore?baseRevision=11`)).status, 409);
  assert.equal((await cloud.call("POST", `${save}/copies/1/restore?baseRevision=12`)).status, 404);
  const restored = await cloud.call("POST", `${save}/copies/5/restore?baseRevision=12`);
  assert.equal(restored.status, 200);
  const { save: top } = await restored.json();
  assert.deepEqual([top.revision, top.round], [13, 5]);
  assert.ok((await bytesOf(await cloud.call("GET", `${save}/file`))).equals(zip(64, 5)));
  assert.ok((await bytesOf(await cloud.call("GET", `${save}/copies/12/file`))).equals(zip(64, 12)));
});

test("bad uploads are refused and leave nothing behind", async () => {
  assert.equal((await upload({ body: Buffer.from("not a zip at all") })).status, 400);
  assert.equal((await upload({ body: Buffer.from("PK") })).status, 400);
  assert.equal((await upload({ headers: { "x-cloud-meta": "%7Bbroken" } })).status, 400);
  assert.equal((await upload({ headers: { "x-cloud-meta": "a".repeat(9000) } })).status, 400);
  for (const id of ["short", "has%20space", "..%2F..%2Fpasswd", "x".repeat(65)]) {
    assert.equal((await cloud.call("PUT", `/cloud/v1/saves/${id}`, { body: zip() })).status, 400, id);
  }
  assert.deepEqual(await cloud.keys(), []);
  assert.deepEqual(await (await cloud.call("GET", "/cloud/v1/saves")).json(), { saves: [] });
});

test("text that looks like a database command is only text", async () => {
  const name = "x'); DROP TABLE saves; --";
  await upload({ meta: { name, round: "7", device: { a: 1 } } });
  const { saves } = await (await cloud.call("GET", "/cloud/v1/saves")).json();
  assert.deepEqual([saves[0].name, saves[0].round, saves[0].device], [name, null, null]);
});

test("limits: file size, uploads a day, total storage", async () => {
  assert.equal((await upload({ body: zip(40 * 1024 * 1024 + 1) })).status, 413);

  await upload();
  await cloud.db.prepare("UPDATE upload_days SET uploads = 199").run();
  assert.equal((await upload({}, "?baseRevision=1")).status, 200);
  assert.equal((await upload({}, "?baseRevision=2")).status, 429);
  assert.equal((await upload({ as: "bek@example.com" })).status, 201, "one person's limit is not another's");

  await cloud.db.prepare("DELETE FROM upload_days").run();
  await cloud.db.prepare("UPDATE save_copies SET bytes = 5368709120 WHERE revision = 2").run();
  assert.equal((await upload({}, "?baseRevision=2")).status, 507);
});

test("a 20 MB save comes back unchanged", async () => {
  const body = Buffer.concat([zip(4), crypto.getRandomValues(Buffer.alloc(65536))]);
  const big = Buffer.alloc(20 * 1024 * 1024, body);
  assert.equal((await upload({ body: big })).status, 201);
  assert.ok((await bytesOf(await cloud.call("GET", `${save}/file`))).equals(big));
  assert.equal((await cloud.call("POST", `${save}/copies/1/restore?baseRevision=1`)).status, 200);
  assert.ok((await bytesOf(await cloud.call("GET", `${save}/file`))).equals(big));
});

test("unknown addresses and methods are refused", async () => {
  assert.equal((await cloud.call("GET", "/cloud/v1/crash")).status, 404, "the crash route is not in this build");
  assert.equal((await cloud.call("POST", save)).status, 404);
  assert.equal((await cloud.call("GET", `${save}/copies/-1/file`)).status, 400);
  assert.equal((await cloud.call("GET", "/cloud/v2/saves")).status, 404);
  assert.equal(new URL(SITE).protocol, "https:");
});

test("with a setting missing, everyone is refused", async () => {
  for (const bindings of [{ ACCESS_AUD: "" }, { ACCESS_TEAM_DOMAIN: "" }, { ACCESS_TEAM_DOMAIN: "evil.example" }]) {
    const unset = await start({ bindings });
    try {
      assert.equal((await unset.call("GET", "/cloud/v1/me")).status, 401, JSON.stringify(bindings));
    } finally {
      await unset.stop();
    }
  }
});

test("the warm-up practises a save at startup and puts everything back", async () => {
  const probe = await start({ entry: "tests/warm-up-probe.js" });
  try {
    assert.deepEqual(await (await probe.call("GET", "/")).json(), { practice: "done", native: true });
  } finally {
    await probe.stop();
  }
});

test("the warm-up's pretend sign-in opens nothing", async () => {
  const practice = await import("../build/practice-token.js");
  const fresh = await start();
  try {
    for (const [method, address] of PRIVATE) {
      const response = await fresh.call(method, address, { auth: practice.token, body: method === "PUT" ? zip() : undefined });
      assert.equal(response.status, 401, `${method} ${address}`);
    }
  } finally {
    await fresh.stop();
  }
});
