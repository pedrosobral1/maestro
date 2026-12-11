# Maestro

[![CI](https://github.com/pedrosobral1/maestro/actions/workflows/ci.yml/badge.svg)](https://github.com/pedrosobral1/maestro/actions/workflows/ci.yml)

A practice studio for guitarists. You open or record a take, Maestro finds its chords and beat, and
you turn that into an editable chord sheet you can loop, correct and play along with. It was built
for flamenco, so it thinks in *compases* and capo shapes, but it works for any guitar recording.

It runs in two places with one codebase:

- **On your Mac**, as a local studio. Audio analysis runs here, on your own files, and nothing leaves
  the machine.
- **Online**, as an invite-only private library. Recordings, charts and a study notebook sync between
  devices behind OpenID Connect sign-in, with files in a private S3 bucket.

![Analysis: chord timeline and compás sheet for a take](docs/screenshots/analysis.png)

<sub>The take in the screenshots is synthesised for this README: the Andalusian cadence Am–G–F–E at
100 BPM. Chordino found the four chords, the beat tracker found 99.4 BPM, and the key estimate came
back as E flamenco Phrygian.</sub>

## What it does

- **Chord detection.** [Chordino](https://github.com/c4dm/nnls-chroma) finds timed chord changes. Maestro
  simplifies the raw output into a playable draft, hides brief detours that return to the held chord,
  and lets you correct or confirm any chord. Corrections are saved per chord with the take.
- **Beat and key.** A librosa beat tracker estimates tempo and beat 1, and a chroma-based estimate
  suggests the key (including flamenco Phrygian), with an alternative when it is unsure.
- **Compás sheet.** Chords are placed on a bar-and-beat grid in 2/4, 3/4, 4/4, 6/8 or 12-beat compás.
  During playback the current beat is highlighted, and you can loop one compás.
- **Capo shapes.** Everything is stored as sounding chords and shown as the shape you finger for the
  capo you choose, so changing the capo never rewrites the chart.
- **Harmony editor.** Charts are plain Markdown files on disk. If you edit one in another editor while
  Maestro has it open, changes to different lines merge (diff3); overlapping edits show both versions.
- **Guitar isolation.** Demucs (`htdemucs_6s`, MLX build) separates the guitar stem on Apple Silicon.
- **Portable arrangements.** A `.maestro.json` file carries the chart, capo, tempo and corrections. It
  is tied to the audio by SHA-256, so it opens with the same take even after a rename.
- **Study notebook.** Files, links and practice tasks per style.

![Harmony editor: auto-analysed intro on a compás grid](docs/screenshots/harmony-editor.png)

## Architecture

```mermaid
flowchart LR
  subgraph Mac["Mac (local mode)"]
    UI1[React UI] -->|loopback only| API1[Express API]
    API1 --> Tools["afconvert · Chordino · librosa · Demucs<br/>(child processes, timeouts)"]
    API1 --> FS[(Recordings/ and Charts/)]
  end
  subgraph Server["Server (hosted mode)"]
    CF[Cloudflare] --> Caddy --> API2[Express API on 127.0.0.1]
    API2 --> PG[(PostgreSQL)]
    API2 -.signs 5-minute URLs.-> S3[(Private S3 bucket)]
  end
  UI2[Browser] --> CF
  UI2 -->|upload / playback with signed URL| S3
  API2 <-->|OIDC + PKCE| IdP[Identity provider]
```

```
server/
  api.js            routes; local-only audio routes are not mounted in hosted mode
  accounts.js       OIDC sign-in, invite list, sessions
  library.js        private library: files, charts, study notebook (owner-scoped)
  library-schema.sql
  recordings.js     Recordings folder listing and safe path resolution
  drafts.js         Markdown charts on disk with three-way merge
  key.js            key estimate from chroma
  track-beats.py    beat tracker (librosa)
  isolate-guitar.py guitar stem (Demucs MLX)
src/
  App.tsx           workspace shell and navigation
  Studio.tsx        player, chord timeline, harmony editor, song chart
  music.ts          chords, capo shapes, chord draft
  tablature.ts      compás sheet format
  autoIntro.ts      placing chords on the estimated beat grid
  arrangementFile.ts, playbackGrid.ts, storageAdapters.ts, ...
deploy/             Caddyfile, hardened systemd unit, release script
docs/deployment.md  how the hosted library is deployed, and why
```

## Security design

| Threat | Defence |
|---|---|
| A web page talks to the local server (CSRF) | Audio and file routes require a custom `X-Maestro-Local` header, which a cross-site page cannot send without a CORS preflight that the server never approves. `Sec-Fetch-Site: cross-site` is refused. |
| DNS rebinding against `127.0.0.1` | The local API answers only when `Host` is `127.0.0.1`, `localhost` or `[::1]`. Tested. |
| Path traversal into the Recordings folder | Names are resolved against the real path of the folder; `..`, absolute paths, hidden files and symlinks that leave the folder are refused. Tested. |
| Command injection through audio tools | Tools run with `execFile` (no shell), fixed arguments and temporary files, with a timeout and an output cap. |
| Session theft | Opaque 256-bit session tokens, stored only as SHA-256 hashes, in a `__Host-` cookie (`Secure`, `HttpOnly`, `SameSite=Lax`). |
| Login CSRF and code interception | Authorization Code with PKCE (S256), `state` and `nonce`; the attempt is sealed in an encrypted short-lived cookie (A256GCM). |
| Uninvited or unverified accounts | The ID token must carry `email_verified: true` and an invited address. The invite list is checked again on every request. |
| Cross-site writes on the hosted API | State-changing requests must carry the exact `Origin` of the site. |
| One user reading another's files | Every query is scoped by the provider's subject ID; file IDs are UUIDs; signed URLs last 5 minutes. |
| Tampered or swapped uploads | The browser announces the SHA-256; the upload is signed with that checksum and checked again before the file is accepted. |
| Lost updates on charts | Charts are versioned; a save with a stale revision gets `409` and the editor asks you to reopen. |
| Attacks on the server | Cloudflare in front, origin firewall and Authenticated Origin Pulls, Caddy security headers, a non-root systemd unit with a read-only system. See [deployment](docs/deployment.md). |
| Vulnerable or leaked code | CI runs the tests, `npm audit`, gitleaks over the full history and CodeQL. |

## Run it

Requirements: Node.js 24 and macOS (audio decoding uses `afconvert`). Chord detection needs the
Vamp host and the Chordino plugin (`brew install vamp-plugin-sdk`, then build
[nnls-chroma](https://github.com/c4dm/nnls-chroma)). Set `MAESTRO_VAMP_HOST` if the host is not in
Homebrew's default path.

```sh
npm ci
mkdir -p Recordings
npm run dev          # http://127.0.0.1:4173
```

Optional local tools, installed with [uv](https://docs.astral.sh/uv/):

```sh
uv venv --python 3.13 .venv-beats && uv pip install --python .venv-beats/bin/python librosa==0.11.0
uv venv --python 3.13 .venv && uv pip install --python .venv/bin/python demucs-mlx==1.6.1   # Apple Silicon
```

Production build: `npm run build && npm start`. Set `MAESTRO_DATA_DIR` to keep `Recordings/` and
`Charts/` somewhere else, such as a mounted backup share.

The hosted library needs PostgreSQL (`server/library-schema.sql`), a private S3-compatible bucket and
an OIDC provider; see [`deploy/env.example`](deploy/env.example) and [docs/deployment.md](docs/deployment.md).

## Checks

```sh
npm run build   # TypeScript strict, no unused locals, then the Vite build
npm test        # server tests (node:test, PGlite for PostgreSQL) and frontend tests (Vitest)
```

The server tests run the library against an in-process PostgreSQL (PGlite), without contacting
storage, and cover sign-in (state, invite list, verified email), sign-out, owner isolation and chart
revisions, plus the local API's Host check and path handling. The frontend tests cover capo transposition, the chord
draft, the compás sheet, arrangement files and the playback beat grid.

## Design decisions

- **Analysis stays on the Mac.** Chordino, librosa and Demucs are heavy and some are Apple Silicon
  builds. Keeping them local means the server is small and never runs code on uploaded audio.
- **Charts are Markdown files.** They are readable, diffable and editable in any editor. The cost is
  a merge step, which is why the editor uses three-way merge rather than last-write-wins.
- **Store sounding chords, show shapes.** One source of truth survives capo changes and transposition.
- **Files bypass the server.** Signed URLs move audio straight between the browser and the bucket, so
  a 100 MB take does not load the app server. The cost is a CORS policy on the bucket and an extra
  verification step on completion.
- **Invite-only by design.** It is a personal tool, so sign-up is closed and the invite list lives in
  the server's environment, not the database.
