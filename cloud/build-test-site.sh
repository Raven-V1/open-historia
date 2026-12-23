#!/bin/bash
# Builds everything the test site needs, on a machine that may not have Rust
# (Cloudflare's build machine does not). Run from the repository's root, after
# `npm ci`. Then: npx wrangler@4.177.0 deploy --config cloud/wrangler.test.jsonc
set -euo pipefail

rust=1.97.0
if ! command -v rustup >/dev/null; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain "$rust"
  . "$HOME/.cargo/env"
fi
rustup target add wasm32-unknown-unknown
if ! worker-build --version 2>/dev/null | grep -q '0\.9\.0'; then
  cargo install worker-build --version 0.9.0 --locked
fi

(cd cloud && worker-build --release && node practice-token.mjs)
npm run build:web
