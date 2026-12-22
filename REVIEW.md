# Review checklist: cloud service

For whoever reviews a change to `cloud/` or to the game's cloud saves. The reviewer is not the one who wrote the change. Only the owner approves a merge or a deploy.

## Read

- [ ] The behavior matches [docs/historia/spec.md](docs/historia/spec.md), or the spec changed with it
- [ ] Every new address is behind `auth::player`, and every query names the owner
- [ ] Values reach the database only through `bind`, never inside the query text
- [ ] No secret, email or file name in code, logs or error messages
- [ ] Cryptography stays in `cloud/src/auth.rs` and uses only the platform's own functions
- [ ] No new package without a reason, and the lockfiles are committed

## Run

- [ ] `cargo test`, `cargo clippy` and `cargo fmt --check` in `cloud/`
- [ ] `npm run build`, `npm run build:crash-test` and `npm test` in `cloud/`
- [ ] `npm test` in the root
- [ ] Rust and npm packages scanned: no known critical or high flaw in what ships
- [ ] The deployed build does not have the `crash-test` feature

## Before a deploy

Fill this in with real results and give it to the owner.

| Check | Result | What is left |
| --- | --- | --- |
| Database change applied, checked and backed up | | |
| Signed out: every private address refuses reads and changes | | |
| Expired and altered sign-ins refused | | |
| A second person cannot list, open, change or delete a save | | |
| Same turn, chats and advisor on two devices | | |
| Two devices at once: both copies survive and the game asks | | |
| Connection lost during a save: the game says so and tries again | | |
| An older copy restores, and the newer one is still there | | |
| Processing time per request under the plan's limit | | |
| Real browser, phone size too | | |
