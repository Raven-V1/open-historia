# Plan

Tasks in order. "Yes" marks what the owner must approve, each time. The dated version is the development plan he was given on December 22, 2026.

## 1. Rust test service

- [x] Service, database schema and limits, as in [spec.md](spec.md)
- [x] Tests in Cloudflare's local runtime, with invented people
- [x] Check that the tests catch the shared-file-name bug of pull request 1
- [x] Scan the Rust packages for known flaws

## 2. The game's side

- [ ] Bring over the game screens of pull request 1 (not its server)
- [ ] Save by itself after every turn, with retry and a visible state
- [ ] Offer the newest cloud game when the menu opens
- [ ] List and restore older copies
- [ ] Update notice and interface strings
- [ ] Trace the npm packages that the audit flagged

## 3. Test site

- [ ] Yes: create the storage and database for the test site, and for the real one
- [ ] Yes: Google sign-in, set up by the owner because it involves a secret
- [ ] Yes: deploy the test site, behind the sign-in, with its own storage
- [ ] Measure processing time per request against the free plan's 10 ms
- [ ] Decide: Rust, or the JavaScript service of pull request 1 with its bug fixed

## 4. Release

- [ ] Fill in the checks in [REVIEW.md](../../REVIEW.md) with real results
- [ ] Yes: pull request, merge, and deploy, asked one by one

## 5. Afterwards

- [ ] AI through Cloudflare, with a daily budget and no key in the browser
- [ ] Settings that follow the player
- [ ] Content-Security-Policy for the game's own pages, report-only first
- [ ] Remove files left behind by an upload that was cut off before the database step
