# Maestro

[![CI](https://github.com/pedrosobral1/maestro/actions/workflows/ci.yml/badge.svg)](https://github.com/pedrosobral1/maestro/actions/workflows/ci.yml)

A practice studio for guitarists. You open or record a take, Maestro finds its chords and beat, and
you turn that into an editable chord sheet you can loop, correct and play along with. It was built
for flamenco, so it thinks in *compases* and capo shapes, but it works for any guitar recording.

It runs in two places with one codebase:

- **On your Mac**, as a local studio. Audio analysis runs here, on your own files, and nothing leaves
  the machine.
- **Online**, as an invite-only private library. Recordings, charts and a study notebook sync between
  devices behind OpenID Connect sign-in, with files in a private S3 bucket. Harmony analysis runs the
  same code as on the Mac, in a sandboxed analyser on the server with no network.

![Analysis: chord timeline and compás sheet for a take](docs/screenshots/analysis.png)

<sub>The take in the screenshots is synthesised (`npm run demo:audio` writes it): the Andalusian cadence Am–G–F–E at
100 BPM. Chordino found the four chords, the beat tracker found 99.4 BPM, and the key estimate came
back as E flamenco Phrygian.</sub>

## What it does

- **Chord detection.** [Chordino](https://github.com/c4dm/nnls-chroma) finds timed chord changes. Maestro keeps
  the full chord (Bbmaj7, Gm6, D7/F#), hides brief detours that return to the held chord, and lets you
  correct or confirm any chord. Corrections are saved per chord with the take.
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
    API1 --> Tools["ffmpeg · Chordino · librosa · Demucs<br/>(child processes, timeouts)"]
    API1 --> FS[(Recordings/ and Charts/)]
  end
  UI2[Browser] --> CF[Cloudflare edge]
  CF -->|443 only, Authenticated Origin Pulls| Caddy
  subgraph Server["Server (hosted mode)"]
    Caddy --> API2[Express API on 127.0.0.1]
    API2 --> PG[(PostgreSQL)]
    API2 -->|Unix socket| AN["Analyser: ffmpeg · Chordino · librosa<br/>(own user, no network)"]
  end
  API2 -.signs 5-minute URLs.-> S3[(Private S3 bucket)]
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
  analysis.js       ffmpeg decode, Chordino chords, key, beats (shared by local and hosted)
  analyzer.js       sandboxed hosted analyser on a Unix socket
  library-analysis.js  hosted analysis jobs, per-account daily limits
  backup.js         encrypted export of one account's rows and audio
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
| One session hammering the library | Each account gets 300 library requests a minute, then `429` with `Retry-After`. Cloudflare rate-limits the sign-in routes. Tested. |
| Tampered or swapped uploads | The browser announces the SHA-256; the upload is signed with that checksum and checked again before the file is accepted. |
| Lost updates on charts | Charts are versioned; a save with a stale revision gets `409` and the editor asks you to reopen. |
| Attacks on the server | Cloudflare in front, origin firewall and Authenticated Origin Pulls, Caddy security headers (a strict Content-Security-Policy, HSTS, no framing), a non-root systemd unit with a read-only system. See [deployment](docs/deployment.md). |
| Vulnerable or leaked code | CI runs the tests, `npm audit`, gitleaks over the full history and CodeQL. |

## Run it

Local mode runs on **macOS**, and audio is decoded with **ffmpeg** (`brew install ffmpeg`). You need **Node.js 24**;
the UI, the tests and the build work without any audio tools.

```sh
npm ci
npm run demo:audio   # writes Recordings/Andalusian cadence (demo).wav, a synthetic take
npm run dev          # http://127.0.0.1:4173
```

Open **Recording**, pick the demo take from the Recordings list, or use **Open audio** in **Analysis**.
`Recordings/` and `Charts/` are created on first start; set `MAESTRO_DATA_DIR` to keep them elsewhere,
such as a mounted backup share. For a production build: `npm run build && npm start`.
Port 4173 busy? Use `npm run dev -- --port 5173` or `PORT=5173 npm start`, and change the port in the
`curl` examples below.

### Chord detection (Chordino)

Chord detection needs the Vamp host and the [NNLS Chroma / Chordino](https://github.com/c4dm/nnls-chroma)
plugin. Without them the app still runs, and analysis answers with a setup hint instead of chords.

```sh
brew install vamp-plugin-sdk boost
git clone https://github.com/c4dm/nnls-chroma.git && cd nnls-chroma
V=$(brew --prefix vamp-plugin-sdk); B=$(brew --prefix boost)
make -f Makefile.osx VAMP_SDK_DIR=$V/lib BOOST_ROOT=$B/include CPPFLAGS="-I$V/include" \
  ARCHFLAGS="-arch $(uname -m) -mmacosx-version-min=11.0"
mkdir -p ~/Library/Audio/Plug-Ins/Vamp
cp nnls-chroma.dylib nnls-chroma.cat nnls-chroma.n3 ~/Library/Audio/Plug-Ins/Vamp/
$V/bin/vamp-simple-host --list | grep -i chordino   # should list the Chordino outputs
```

Maestro looks for the host at `/opt/homebrew/opt/vamp-plugin-sdk/bin/vamp-simple-host` (Apple
Silicon Homebrew). On an Intel Mac, set
`MAESTRO_VAMP_HOST=/usr/local/opt/vamp-plugin-sdk/bin/vamp-simple-host`.

### Beat tracking and guitar isolation (optional)

Both run in Python environments inside the project folder, installed with [uv](https://docs.astral.sh/uv/).
Expect roughly 300 MB for each, plus the Demucs model weights on its first run.

```sh
uv venv --python 3.13 .venv-beats && uv pip install --python .venv-beats/bin/python -r server/requirements-beats.txt
uv venv --python 3.13 .venv && uv pip install --python .venv/bin/python demucs-mlx==1.6.1   # Apple Silicon
```

### Try the API directly

The UI calls a small local API. With the server running and the demo take generated:

```sh
take="Recordings/Andalusian cadence (demo).wav"
curl -s -X POST -H 'X-Maestro-Local: 1' -H 'Content-Type: application/octet-stream' \
  --data-binary @"$take" 'http://127.0.0.1:4173/api/analyze?key=1&beats=1'
# The defences in the table above, from the outside:
curl -s -o /dev/null -w '%{http_code}\n' -X POST --data-binary @"$take" http://127.0.0.1:4173/api/analyze          # 403, no local header
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: evil.example' http://127.0.0.1:4173/api/workspace              # 403, DNS rebinding
```

Under `npm run dev`, Vite's own host check answers the second request first; `npm start` shows
Maestro's.

The hosted library needs PostgreSQL (`server/library-schema.sql`), a private S3-compatible bucket and
an OIDC provider; see [`deploy/env.example`](deploy/env.example) and [docs/deployment.md](docs/deployment.md).

## Checks

```sh
npm run build   # TypeScript strict, no unused locals, then the Vite build
npm test        # server tests (node:test, PGlite for PostgreSQL) and frontend tests (Vitest)
```

The server tests run the library against an in-process PostgreSQL (PGlite), without contacting
storage, and cover sign-in (state, invite list, verified email), sign-out, owner isolation and chart
revisions and the per-account rate limit, plus the local API's Host check, path handling and data-folder creation. The frontend tests cover capo transposition, the chord
draft, the compás sheet, arrangement files and the playback beat grid.

## Design decisions

- **One analysis, two places.** `server/analysis.js` runs on the Mac and on the server, so a take gets
  the same chords, key and beats in both. On the server it runs in its own service with no network, no
  access to the app's secrets, 1 GB of memory and one job at a time, because uploaded audio is
  untrusted input to ffmpeg. Demucs stays on the Mac: it is too heavy for a small server.
- **Charts are Markdown files.** They are readable, diffable and editable in any editor. The cost is
  a merge step, which is why the editor uses three-way merge rather than last-write-wins.
- **Store sounding chords, show shapes.** One source of truth survives capo changes and transposition.
- **Files bypass the server.** Signed URLs move audio straight between the browser and the bucket, so
  a 100 MB take does not load the app server. The cost is a CORS policy on the bucket and an extra
  verification step on completion.
- **Invite-only by design.** It is a personal tool, so sign-up is closed and the invite list lives in
  the server's environment, not the database.
