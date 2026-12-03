# Remora

A fast, self-hosted companion UI for TrueNAS SCALE. Remora runs next to your NAS (like the
fish it is named after) and shows what you check every day on one live screen: pool health
and usage, throughput, ARC, alerts, running jobs and a fast dataset table. Anything rare
stays in the official UI.

It talks to the TrueNAS middleware over the versioned JSON-RPC 2.0 WebSocket API through a
small server-side proxy that holds the API key. The browser never sees the key.

**Status: phase 1, a read-only live dashboard.** Remora makes no calls that change state.
Background and roadmap: [docs/spec.md](docs/spec.md).

## Features (phase 1)

- **Overview**: pool tiles (usage, health, scrub state), network and disk throughput, ARC hit
  rate, alert summary and system info.
- **Datasets**: a virtualized table that pages through `pool.dataset.query` with
  `select`/`limit`/`offset` and a limited set of ZFS properties, so large trees stay fast.
- **Alerts** and **jobs**, updated from TrueNAS push events (`core.subscribe`), not polling.
  A job tray shows progress of running jobs on every page.
- **Ctrl+K / ⌘K** command palette for navigation.
- Pinned to one API version (`/api/v25.10.5`, say), with TypeScript types generated from
  that version's schema. A TrueNAS upgrade keeps the old endpoint, so nothing breaks
  silently. When the box starts offering a newer API version, Remora shows a notice until
  you regenerate the types. (API versions only change when the API does: a 25.10.8 box
  still serves v25.10.5 as its newest.)

## Running locally

Needs Node 24 or newer and a machine that can reach the NAS.

1. **Create a read-only API key.** In TrueNAS, create (or use) a user with only the
   *Read-Only Administrator* role, then create an API key for that user. Never use root.
2. **Configure.** Copy `.env.example` to `.env` and set `TRUENAS_HOST` and `TRUENAS_API_KEY`.
3. **Pin the certificate.** TrueNAS ships a self-signed certificate. Rather than turning
   verification off, pin its fingerprint:

   ```sh
   npm install
   npm run tls:fingerprint   # prints TRUENAS_TLS_FINGERPRINT=... ; paste it into .env
   ```

   Check the fingerprint against the certificate in the TrueNAS UI
   (*Credentials → Certificates*). When TrueNAS renews the certificate, run this again.
4. **Start.**

   ```sh
   npm run dev      # http://localhost:5173
   ```

Remora only connects over TLS (`wss://`). TrueNAS revokes an API key that is ever sent over
plain HTTP, so `http://` and `ws://` hosts are refused.

### Without the NAS: recorded fixtures

On the LAN, record the responses and push events Remora uses:

```sh
npm run api:fixtures              # writes fixtures/<api version>/
```

Then run anywhere with `REMORA_FIXTURES=fixtures/v25.10.5 npm run dev`. Serial numbers,
job arguments and job credentials are stripped, but pool, dataset and host names are kept,
so `fixtures/` is gitignored. Copy the directory to another machine yourself if you need it there.

### Regenerating API types

```sh
npm run api:generate                          # version the box reports as current
npm run api:generate -- --api-version v25.10.5
npm run api:generate -- --offline             # from the committed schema/ only
```

This calls `core.get_methods` on the box, saves the raw schema to `schema/<version>/` and
writes `src/lib/api/generated/`. Commit both. Method shapes are never written by hand.

## Docker

```sh
docker build -t remora .
docker run --rm -p 3000:3000 --env-file .env remora
```

The image runs as a non-root user, listens on port 3000 and has a health check on `/healthz`.
It works with a read-only root filesystem (mount an `emptyDir` at `/tmp`). Behind a reverse
proxy, set `ORIGIN` to the public URL, e.g. `ORIGIN=https://remora.example.com`.

## Kubernetes

Any cluster works. The essentials: one replica (it holds one shared connection to the NAS), the
API key from a Secret, `TRUENAS_HOST` and `TRUENAS_TLS_FINGERPRINT` as plain env vars, probes on
`/healthz` (it answers whether or not the NAS is reachable, so a NAS outage never restarts the
pod), and a proxy that streams Server-Sent Events on `/api/live` without buffering. The pod
meets the `restricted` Pod Security level.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `TRUENAS_HOST` | yes | Host name or IP of the NAS, optionally with `:port`. No scheme. |
| `TRUENAS_API_KEY` | yes | Read-only API key. Never logged and never sent to the browser. |
| `TRUENAS_TLS_FINGERPRINT` | recommended | SHA-256 fingerprint of the NAS certificate. Without it, the certificate must chain to a trusted CA. |
| `TRUENAS_TLS_INSECURE` | no | `true` skips certificate checks. Only for throwaway test boxes. |
| `TRUENAS_API_VERSION` | no | API version for `api:generate` and `api:fixtures`, e.g. `v25.10.5`. |
| `REMORA_FIXTURES` | no | Serve recorded fixtures from this directory instead of a live box. |
| `PORT`, `HOST` | no | Listen address of the production server (default `0.0.0.0:3000`). |

## Security notes

- Remora has **no login of its own in phase 1**. Anyone who can reach it can see the
  dashboard (read-only). Keep it on your LAN or behind an authenticating proxy. Write
  operations will not ship without authentication.
- The proxy only forwards methods on a read-only allowlist
  (`src/lib/server/truenas/allowlist.ts`), checked before anything is sent to TrueNAS.
- Job arguments (which can contain credentials) are never forwarded to the browser, and
  alerts are rendered as plain text.

## Development

```sh
npm test          # Vitest: connection, proxy logic, type generation, palette
npm run check     # svelte-check / TypeScript
npm run build     # production build in build/
```

| Path | What |
| --- | --- |
| `src/lib/server/truenas/` | WebSocket JSON-RPC client: login, backoff, TLS pinning, allowlist, fixtures |
| `src/lib/server/hub.ts` | Shared live state, fed by push events, fanned out over SSE |
| `src/lib/server/queries.ts` | Every call Remora makes, in one place |
| `src/lib/api/generated/` | Generated API types for the pinned version |
| `src/routes/api/` | `live` (SSE stream) and `datasets` (paged table data) |
| `scripts/` | `api-generate`, `api-fixtures`, `tls-fingerprint` |

The code in `src/lib/server/truenas/` and `scripts/` runs directly under Node's built-in
TypeScript support, so it uses explicit `.ts` import extensions and only erasable syntax.
