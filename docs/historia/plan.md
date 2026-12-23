# Plan

Tasks in order. "Yes" marks what the owner must approve, each time. The dated version is the development plan he was given on December 22, 2026.

## 1. Rust test service

- [x] Service, database schema and limits, as in [spec.md](spec.md)
- [x] Tests in Cloudflare's local runtime, with invented people
- [x] Check that the tests catch the shared-file-name bug of pull request 1
- [x] Scan the Rust packages for known flaws

## 2. The game's side

- [x] Bring over the game screens of pull request 1 (not its server)
- [x] Save by itself after every turn, with retry and a visible state
- [x] Offer the newest cloud game when the menu opens
- [x] List and restore older copies
- [x] Update notice and interface strings
- [x] Trace the npm packages that the audit flagged

Checked on December 22, 2026, on one machine with invented data: a computer-sized and a phone-sized browser against the Rust service in Cloudflare's local runtime. Turns were written straight into the game, because no AI key was used. Passed: save after a turn, Continue on an empty phone, two devices on one game, no connection and retry, an ended sign-in, going back to an older copy. That run was done by hand and is not in the test suite; the timers and retry have no automatic test yet.

Packages, `npm audit --omit=dev` on December 22, 2026: 26 flagged (3 critical, 14 high, 9 moderate). Of the 130 packages in the website build, one is flagged: `fflate` (moderate, an endless loop on a malformed ZIP; fixed in 0.8.3). The others belong to the desktop app, its local server and the build tools.

## 3. Test site

- [x] Storage and database for the test site: created December 22, 2026, on the free plan, after the owner said to go ahead
- [ ] Yes: create the storage and database for the real site
- [ ] Yes: Google sign-in, set up by the owner because it involves a secret
- [x] Yes given December 22, 2026: test site `belvenar-historia-test`, built by Cloudflare from this branch with its own build key, behind Cloudflare Access for the owner's address only. Sign-in is by emailed code until Google is set up
- [x] Check the test site signed out (all reads, writes and forged tokens sent to the sign-in) and signed in (save, download, conflict, bad file, restore, delete, and Continue in a browser with an empty library)
- [ ] Check the test site on a real phone
- [x] Measure processing time per request against the free plan's 10 ms. December 22, 2026, 61 requests, none failed: reading 0 to 2 ms; repeated saves 1 to 7 ms; the first save after a pause 9 and 11 ms; the first request of all 10 ms; restore 9 ms
- [x] Cut the first save's cost: two trips to the database instead of six, and the service practises a save while it starts (`cloud/warm-up.js`). Before this, a save on a freshly started service took 17 ms
- [x] Measure that first save again: 12 ms straight after a deployment (17 before), 8 ms after 35 idle minutes, 5 to 6 ms every 6 minutes. No request has failed, but this is close to the limit, so keep watching it
- [ ] Decide: Rust, or the JavaScript service of pull request 1 with its bug fixed

## 4. Release

- [ ] Fill in the checks in [REVIEW.md](../../REVIEW.md) with real results
- [ ] Yes: pull request, merge, and deploy, asked one by one

## 5. Afterwards

- [ ] AI through Cloudflare, with a daily budget and no key in the browser
- [ ] Settings that follow the player
- [ ] Content-Security-Policy for the game's own pages, report-only first
- [ ] Remove files left behind by an upload that was cut off before the database step
