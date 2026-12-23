// Runs the built Rust service in Cloudflare's own local runtime (workerd), with
// a local database and file storage, and a made-up Access team that signs
// tokens for invented people. Nothing here reaches the internet.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";

const root = fileURLToPath(new URL("..", import.meta.url));
export const SITE = "https://historia.test";
export const TEAM = "https://invented-team.cloudflareaccess.com";
export const AUD = "invented-audience";

const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const newKeys = () => crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
const encode = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

const teamKeys = await newKeys();
export const strangerKeys = await newKeys();
const certs = {
  keys: [{ ...(await crypto.subtle.exportKey("jwk", teamKeys.publicKey)), kid: "k1", alg: "RS256", use: "sig" }],
};

export const claims = (email = "ana@example.com", changes = {}) => ({
  aud: [AUD], iss: TEAM, email, exp: Math.floor(Date.now() / 1000) + 600, ...changes,
});

export const token = async (body = claims(), { header = { alg: "RS256", kid: "k1" }, keys = teamKeys } = {}) => {
  const signed = `${encode(header)}.${encode(body)}`;
  const signature = await crypto.subtle.sign(RSA.name, keys.privateKey, Buffer.from(signed));
  return `${signed}.${Buffer.from(signature).toString("base64url")}`;
};

export const zip = (size = 64, fill = 1) => {
  const bytes = Buffer.alloc(size, fill);
  bytes.set([0x50, 0x4b, 3, 4]);
  return bytes;
};

export const start = async ({ build, entry = build ? undefined : "start.js", bindings = {} } = {}) => {
  // The deployed entry, or a plain build without the warm-up.
  const dir = entry ? root : path.join(root, build);
  const files = entry
    ? [entry, "start.js", "warm-up.js", "build/index.js", "build/practice-token.js", "build/index_bg.wasm"]
    : readdirSync(dir, { recursive: true }).map(String).filter((file) => /\.(js|mjs|wasm)$/.test(file));
  const modules = [...new Set(files)]
    .sort((a, b) => Number(b === "index.js") - Number(a === "index.js"))
    .map((file) => ({ type: file.endsWith(".wasm") ? "CompiledWasm" : "ESModule", path: path.join(dir, file) }));
  let certRequests = 0;
  const mf = new Miniflare(convertV4MiniflareOptions({
    modulesRoot: dir,
    modules,
    compatibilityDate: "2026-11-04",
    bindings: { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...bindings },
    d1Databases: ["DB"],
    r2Buckets: ["SAVES"],
    serviceBindings: { ASSETS: () => new Response("the static site") },
    outboundService: (request) => {
      if (request.url !== `${TEAM}/cdn-cgi/access/certs`) return new Response("blocked", { status: 599 });
      certRequests += 1;
      return Response.json(certs);
    },
  }));
  await mf.ready;
  const db = await mf.getD1Database("DB");
  const files2 = await mf.getR2Bucket("SAVES");
  const sql = readFileSync(path.join(root, "migrations/0001_saves.sql"), "utf8").replace(/--.*$/gm, "");
  await db.batch(sql.split(";").map((s) => s.trim()).filter(Boolean).map((s) => db.prepare(s)));

  // One request, as a signed-in browser on the site would send it.
  const call = async (method, address, { as = "ana@example.com", auth, body, meta, headers = {} } = {}) => {
    const jwt = auth === undefined ? await token(claims(as)) : auth;
    return mf.dispatchFetch(`${SITE}${address}`, {
      method,
      body,
      headers: {
        ...(jwt ? { "cf-access-jwt-assertion": jwt } : {}),
        ...(method === "GET" ? {} : { origin: SITE }),
        ...(meta ? { "x-cloud-meta": encodeURIComponent(JSON.stringify(meta)) } : {}),
        ...headers,
      },
    });
  };
  const keys = async () => (await files2.list()).objects.map((object) => object.key);
  return { mf, db, files: files2, call, keys, certRequests: () => certRequests, stop: () => mf.dispose() };
};
