// Writes build/practice-token.js: the pretend sign-in that warm-up.js practises with.
// The key is made here, signs one token and is thrown away.
import { writeFileSync } from "node:fs";

const rsa = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const { privateKey, publicKey } = await crypto.subtle.generateKey(rsa, true, ["sign", "verify"]);
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const signed = [
  { alg: "RS256", kid: "practice" },
  { aud: ["practice"], iss: "https://practice.cloudflareaccess.com", email: "practice@example.com", exp: 4102444800 },
].map(encode).join(".");
const signature = Buffer.from(await crypto.subtle.sign(rsa.name, privateKey, Buffer.from(signed))).toString("base64url");
const certs = { keys: [{ ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "practice" }] };
writeFileSync(
  new URL("build/practice-token.js", import.meta.url),
  `export const token = ${JSON.stringify(`${signed}.${signature}`)};\nexport const certs = ${JSON.stringify(certs)};\n`,
);
