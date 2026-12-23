# Cloud save service

Keeps the player's games online so another device can carry on with them. It is a Cloudflare Worker written in Rust. What it does exactly is in [docs/historia/spec.md](../docs/historia/spec.md). It runs on a test site only: the site's `wrangler.jsonc` does not use it yet.

| File | What is in it |
| --- | --- |
| `src/lib.rs` | The addresses, and refusing everything else |
| `src/auth.rs` | Who is asking. All cryptography, done by the platform |
| `src/saves.rs` | Save, list, restore, delete |
| `src/limits.rs` | Every limit, and which older copies stay |
| `migrations/` | The database, one numbered file per change |
| `tests/` | The service, run in Cloudflare's local runtime |

## Build and test

Needs Rust and Node 22 or later. Run once:

```bash
rustup target add wasm32-unknown-unknown
cargo install worker-build --version 0.9.0 --locked
npm ci
```

Then, in this folder:

```bash
cargo test                 # the rules that need no server
npm run build              # the service, into build/, and the sign-in warm-up.js practises with
npm run build:crash-test   # the same with a route that crashes, for one test
npm test                   # both, against a local database and storage
```

`package.json` here holds the test tool only. Nothing from npm is in the service.

## Test site

`wrangler.test.jsonc` describes a separate site, `belvenar-historia-test`, with its own storage and database (both named `historia-saves-test`). `build-test-site.sh` builds it. Cloudflare builds it from this branch. Cloudflare Access stands in front of the whole address, and the service checks the sign-in again itself.

`start.js` is the entry. A service that has been idle must load its compiled code again, and on the free plan a first save spent 17 ms on that, over the limit of 10 ms a request. `warm-up.js` therefore practises one save on pretend storage while the service starts, which has its own allowance of 1 second. The pretend sign-in is made fresh by each build, and the tests check that it opens nothing.
