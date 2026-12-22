# Specification: cloud saves

The exact behavior of the Rust service in `cloud/` and of the game's side of it. The tests in `cloud/tests/` check it.

## Who may ask

- Only `/cloud/*` is answered by the service. Every other address is the static site.
- Every `/cloud/*` request needs a Cloudflare Access token in the `Cf-Access-Jwt-Assertion` header. The service checks its RS256 signature against the team's published keys, then the audience, issuer, expiry, start time and email. Anything missing or wrong is refused with 401, and so is everyone when `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is not set.
- Every change (any method but GET) must also carry an `Origin` equal to the site's own address, or it is refused with 403.
- The database stores `v1:` and the SHA-256 of the lower-case email, never the email. Every query names that owner. Someone else's save answers as if it did not exist.

## Addresses

| Method and address | What it does |
| --- | --- |
| `GET /cloud/v1/me` | The signed-in email |
| `GET /cloud/v1/saves` | The player's cloud games, newest first |
| `PUT /cloud/v1/saves/:slot?baseRevision=&force=` | Upload a new copy. 201 for a new game, 200 for the next revision |
| `DELETE /cloud/v1/saves/:slot` | Delete the game and every copy of it. This cannot be undone |
| `GET /cloud/v1/saves/:slot/file` | Download the newest copy |
| `GET /cloud/v1/saves/:slot/copies` | The kept copies, newest first |
| `GET /cloud/v1/saves/:slot/copies/:revision/file` | Download one copy |
| `POST /cloud/v1/saves/:slot/copies/:revision/restore?baseRevision=&force=` | Put an older copy back on top, as a new revision |

An upload is the zip that the game's Export makes. Its description travels in the `x-cloud-meta` header: name, country, gameDate, round, scenarioName and device.

## Two devices

- Each game has a revision number. An upload names the revision its device last saw.
- If the cloud has moved on, the answer is 409 with the cloud's copy described, and nothing changes. Only `force=1`, sent after the player was asked, goes ahead. The replaced copy is still kept among the older ones.
- Each upload is written under a random name that is never used again. The database then moves the game to it only if the revision is still the expected one. A device that loses that step deletes only its own file.

## Older copies

The newest 10 are kept, plus the newest copy of each of the 7 most recent days that have one. Restoring makes a new revision, so it removes nothing.

## Limits

| Limit | Value | Answer |
| --- | --- | --- |
| One file | 40 MB | 413 |
| Uploads by one person in a UTC day | 200 | 429 |
| All files together | 5 GB, half of the free 10 GB | 507 |
| Description | 8 KB | 400 |
| Save id | 8 to 64 letters, digits, `_` or `-` | 400 |
| File type | Must start as a zip file does | 400 |

Uploads and downloads go straight between the browser and storage. The service never holds a file in memory.

## Answers

Private answers carry `Cache-Control: no-store`, `nosniff`, and a policy that lets them load nothing. Errors say what the player can do. They never contain file names, owners or database text.

## The game's side

- On a site that answers `/cloud/v1/me`, the open game is saved by itself after every turn, once it has been quiet for a few seconds.
- A failed save is tried again, and the game says that it is not saved yet.
- When the cloud has a newer game than this device, the menu offers to continue it.
- Anywhere else (the desktop app, a site without the service) no cloud control is shown.
