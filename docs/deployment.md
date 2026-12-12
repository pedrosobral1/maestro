# Deploying the hosted library

The hosted Maestro is the invite-only private library: sign-in, cloud storage for recordings and the
Study notebook. Chord analysis, guitar isolation and the local Recordings folder stay on the Mac, so
the server never runs audio tools.

## How the pieces fit

```
Browser ──HTTPS──▶ Cloudflare (DDoS, WAF, rate limits, bot filtering)
                       │  443 only, Cloudflare IP ranges only, Cloudflare client certificate
                       ▼
                   Caddy (origin certificate) ──▶ Maestro on 127.0.0.1:4175 ──▶ PostgreSQL (local socket)
                                                       │
                                                       └─ signs a 5-minute link for one file
Browser ──── upload / playback with that signed link ────▶ S3-compatible bucket (private)

Sign-in: Browser ──▶ OIDC provider ──▶ /api/account/callback ──▶ Maestro checks the invite list
```

- **The internet reaches only Cloudflare.** The origin firewall allows 443 from Cloudflare's IP
  ranges only, and Caddy also requires Cloudflare's client certificate (Authenticated Origin Pulls).
  Someone who finds the server's IP still cannot go around the proxy.
- **Maestro, PostgreSQL and the bucket are never reachable directly.** Maestro listens on loopback,
  PostgreSQL on a Unix socket, and the bucket has public access disabled.
- **Audio does not pass through the server.** The browser uploads and plays files with a signed URL
  that Maestro creates only for the file's owner and that expires after 5 minutes. The upload is
  accepted only after its SHA-256 matches what the browser announced.
- **Trade-off:** Cloudflare terminates TLS to inspect traffic, so it sees requests and cookies in
  clear. That is accepted in exchange for edge protection the single server could not provide alone.

## Edge settings (before the site is public)

| Setting | Why |
|---|---|
| DNS record proxied, SSL mode **Full (strict)** | All traffic goes through Cloudflare, and Cloudflare checks the origin certificate. |
| Authenticated Origin Pulls with your own CA | Caddy accepts only Cloudflare's client certificate. |
| Managed WAF rules | Blocks known exploit patterns before they reach the server. |
| Rate limit on `/api/account/` | Stops hammering of the sign-in endpoints. |
| Bot filtering on, no "Cache Everything" | Pages and API answers are private per user and must never be cached. |

## Server

1. Build the release on a development machine with `deploy/build-release.sh`. It builds, runs the
   tests and packs only production files and dependencies.
2. Apply `server/library-schema.sql` to the `maestro` database. It is safe to rerun.
3. Configure the bucket: CORS for the exact Maestro origin (`PUT`, `GET`, `HEAD`; headers
   `content-type`, `range`, `x-amz-checksum-sha256`) and a lifecycle rule that expires `staging/`
   after one day.
4. Install `deploy/Caddyfile` (Debian `caddy` package; replace `maestro.example.com` with your hostname and `storage.example.com` in the Content-Security-Policy with your bucket's endpoint host) and `deploy/maestro.service`, and put the
   secrets from `deploy/env.example` in `/etc/maestro/env` (owner root, mode `0600`).
5. Check from outside: an invited user can sign in, upload, reopen and sign out; a second account
   sees only its own files; an uninvited account is refused; the origin IP does not answer directly.

### Why the service file looks like this

| Setting | Why |
|---|---|
| `User=maestro` | Its own unprivileged user, never root. |
| `MAESTRO_HOST=127.0.0.1` | Only reachable through Caddy. |
| `MAESTRO_MODE=hosted` | Turns on sign-in and the library, turns off the Mac-only audio routes. |
| `NoNewPrivileges`, empty `CapabilityBoundingSet` | The process can never gain extra rights. |
| `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices` | Read-only system, no home folders, private temp. |
| `RestrictAddressFamilies`, `RestrictNamespaces`, kernel `Protect*` | Fewer system calls an attacker could use. |
| `MemoryMax=512M`, `TasksMax=64` | One runaway process cannot take down the other services. |
| `UMask=0077` | Files it creates are private to it. |
| `ConditionPathExists=/etc/maestro/env` | It will not start half-configured. |

### Why Caddy

It is a Debian package, so security fixes arrive with unattended-upgrades; client-certificate checks
are built in; and one Caddy can front several small apps on the same server.
