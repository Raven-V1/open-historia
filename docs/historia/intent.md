# Intent

What this fork's own server part is for, and what it is not. Read this first, then [spec.md](spec.md), then [plan.md](plan.md).

## The goal

Play a turn on one device, open the site on another, sign in, and carry on from that same turn, with its chats and advisor.

## Who it is for

One player, the owner of the site. A few others might be let in later, so every save belongs to one person from the start.

## Decided by the owner (December 22, 2026)

- The game is not rewritten. It stays in JavaScript.
- Newly developed server parts are written in Rust, starting with the save service.
- Sign-in is mostly with Google, through a login provider. The game gets no login code of its own.
- Free tiers only, unless the owner says yes to a cost.

## Not in scope

Multiplayer, importing campaigns from other games, and following every update of the original project (only its security fixes).
