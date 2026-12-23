// A Worker that has been idle starts from nothing, and the first request then
// pays to load the compiled code: 17 ms for a save, over the free plan's 10 ms.
// Starting up has its own allowance of 1 second, so the service practises one
// save here first, on a pretend request, database and storage. Nothing in this
// file is reachable from outside, and the practice never sees real settings:
// its sign-in is for an invented team that real requests are not checked against.
import Service from "./build/index.js";
import { certs, token } from "./build/practice-token.js";

const row = {
  slot_id: "practice", revision: 1, file_key: "practice", bytes: 4, name: "Practice", country: null, game_date: null,
  round: 1, scenario_name: null, device: null, created_at: "2026-01-01", updated_at: "2026-01-01",
  saved_at: "2026-01-01", total: 0, uploads: 1,
};

// The service checks that its storage has these names.
class D1Database {
  prepare() { return { bind() { return this; } }; }
  async batch(asks) { return asks.map(() => ({ success: true, results: [row], meta: {} })); }
}
class R2Bucket {
  async put() { return {}; }
  async get() { return { body: {}, bodyUsed: false, arrayBuffer: async () => Uint8Array.of(80, 75, 3, 4).buffer }; }
}

const practise = async (Handler) => {
  const env = {
    ACCESS_TEAM_DOMAIN: "practice.cloudflareaccess.com", ACCESS_AUD: "practice", DB: new D1Database(), SAVES: new R2Bucket(),
  };
  const request = {
    method: "PUT",
    url: "https://practice.invalid/cloud/v1/saves/practice?baseRevision=1",
    headers: new Headers({
      "cf-access-jwt-assertion": token, origin: "https://practice.invalid", "content-length": "4",
      "x-cloud-meta": "%7B%22name%22%3A%22Practice%22%7D",
    }),
    body: {},
  };
  // Startup may not reach the network, make random values or build answers with
  // a body, so these are stood in for during the practice and always put back.
  const { fetch, Response } = globalThis;
  const keys = new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode(JSON.stringify(certs)));
      stream.close();
    },
  });
  globalThis.Response = class {
    constructor(body, { status = 200 } = {}) { Object.assign(this, { body, status, headers: new Headers() }); }
  };
  globalThis.fetch = async () => new globalThis.Response(keys);
  Object.defineProperty(crypto, "randomUUID", { value: () => "practice", configurable: true });
  try {
    const { status, body } = await Handler.prototype.fetch.call({ env, ctx: {} }, request);
    if (status !== 200) throw new Error(`answered ${status}: ${new TextDecoder().decode(body)}`);
  } finally {
    Object.assign(globalThis, { fetch, Response });
    delete crypto.randomUUID;
  }
};

// Only speed is lost if the practice fails, so it must never stop the service.
export const practice = await practise(Service).then(() => "done", (error) => `failed: ${error}`);
if (practice !== "done") console.error(`cloud: warm-up ${practice}`);
