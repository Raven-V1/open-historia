// Needs the crash-test build: npm run build:crash-test
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, zip } from "./harness.js";

test("after a crash the next request is answered and the saves are intact", async () => {
  const cloud = await start({ build: "build-crash" });
  try {
    const save = "/cloud/v1/saves/game-0001";
    assert.equal((await cloud.call("PUT", save, { body: zip() })).status, 201);
    for (let n = 0; n < 5; n += 1) {
      const crashed = await cloud.call("GET", "/cloud/v1/crash").then((r) => r.status, () => "failed");
      assert.notEqual(crashed, 200);
      assert.notEqual(crashed, 404);
      assert.equal((await cloud.call("GET", `${save}/file`)).status, 200);
    }
    assert.equal((await cloud.call("PUT", `${save}?baseRevision=1`, { body: zip() })).status, 200);
  } finally {
    await cloud.stop();
  }
});
