# Remora

Remora is a fast, self-hosted companion web UI for TrueNAS SCALE. Use `remora` as the name for the
repo, the container image, the Kubernetes app directory and the package name. In user-facing text,
describe it as "a companion UI for TrueNAS SCALE", and don't put "TrueNAS" in the product name or logo.

It talks to the TrueNAS middleware over the
versioned JSON-RPC 2.0 WebSocket API, through a small backend proxy. Full background, architecture and
phases: `docs/spec.md`. Read it before starting work. How to run it: `README.md`.

## Goal right now: phase 1, a read-only live dashboard

All items below were verified against file03 on 2026-12-03, except the Docker image build.

- [x] Scaffold the repo (frontend + proxy, TypeScript throughout, one container image)
- [x] Proxy: connect to TrueNAS over WebSocket, authenticate with `auth.login_with_api_key`, reconnect with backoff
      (reconnect/resubscribe covered by tests against a fake server)
- [x] Proxy: read the TrueNAS version with `system.info` and pin the versioned endpoint (`/api/v25.10.5`), never `/api/current`
- [x] Typed API client: generate types from the API schema for the pinned version (no hand-written method shapes)
- [x] Overview page: pool tiles (usage, health), throughput, ARC, alert count
- [x] Datasets page: virtualized table, using `select`/`limit`/`offset` so only the needed fields are fetched
- [x] Alerts and running jobs, updated from subscriptions/push events rather than polling
- [x] Ctrl+K command palette for navigation (actions come in phase 2)
- [x] Dockerfile, plus a README section on running it locally (image build not yet tested: no Docker on the dev machine)

Phase 2 (write operations) only starts once the user signs off on phase 1. Phase 2 also needs
authentication in front of Remora (phase 1 has none; it is read-only and LAN-only).

## What the real API looks like (25.10, learned from file03)

- `core.get_methods` uses the legacy schema format: `accepts` is a list of positional parameter schemas with
  `_required_` flags, `returns` is a one-element list, and `items: [X]` means "array of X" (not a tuple).
  `scripts/lib/typegen.ts` handles this; its tests use trimmed real entries.
- Date-time values arrive as `{"$date": <epoch ms>}` although the schema says ISO string. Generated result types
  use `ApiDate` for them; read them with `toEpochMs` (`src/lib/format.ts`).
- Alert `text` is a `%(name)s` template; the readable message is `formatted` (use `alertMessage`). Render as
  text, never HTML.
- Jobs with `transient: true` are internal housekeeping (`kerberos.wait_for_renewal` runs forever,
  `alert.process_alerts` every minute) and are hidden. Job `arguments` and `credentials` never leave the server.
- `reporting.realtime` lists VLAN interfaces next to their parent NICs; only physical NICs are summed.
- Release and API version differ: file03 runs 25.10.8 and its newest API is still v25.10.5. The newest API
  version is read from the unauthenticated `/api/docs/` index (`apiversions.ts`), not from `system.info`.

## Development target

- Primary test box: `file03`, a TrueNAS SCALE file server with pools `vault` and `minivault`.
  It runs TrueNAS **25.10.8**; its newest API version is **v25.10.5** (endpoint `/api/v25.10.5`; the format
  is `vYY.MM.P`, not `vXX.Y`).
- Use a **read-only API key** for phase 1. Read it from the `TRUENAS_API_KEY` env var, with
  `TRUENAS_HOST` for the host. Keep both in `.env` (gitignored). Never commit a key, and never log it.
- file03 has the default self-signed certificate (CN=localhost). It is pinned with
  `TRUENAS_TLS_FINGERPRINT` (`npm run tls:fingerprint`). That certificate expires 2027-01-30; after
  TrueNAS renews it, update the fingerprint.
- Never call a method that changes state in phase 1. If one seems needed, stop and ask. The proxy enforces
  this with an allowlist in `src/lib/server/truenas/readonly.ts`; only add methods that are read-only on the
  pinned version.
- Development needs a machine on the home LAN to reach file03. When it can't be reached, build against
  recorded fixtures (`npm run api:fixtures`, then `REMORA_FIXTURES=fixtures/<version>`) instead of guessing
  response shapes.

## Decisions

- Frontend: **SvelteKit 3** with `adapter-node`; its server routes are the proxy (one deployable).
  Push to the browser is Server-Sent Events (`/api/live`), fed by one shared TrueNAS connection (`hub.ts`).
- Package manager: **npm**. Test runner: **Vitest**.
- License: not chosen yet (no `LICENSE` file). Ask before adding one.

## Conventions

- Keep the browser bundle small: no UI kitchen-sink libraries; TanStack Query/Table (or the Svelte equivalents) are fine.
- Check method names against the API docs for the pinned version (`https://<host>/api/docs/` or api.truenas.com),
  because methods get deprecated between releases (for example, `pool.scrub.*` → `zpool.scrub.run`).
- All calls Remora makes live in `src/lib/server/queries.ts`, and selected fields in `src/lib/api/fields.ts`,
  so the fixture recorder records exactly what the app asks for.
- SvelteKit 3 differs from 2: config is in `vite.config.ts` (no `svelte.config.js`), the `#lib` alias replaces
  `$lib`, env vars are declared in `src/env.ts` and imported from `$app/env/private`, `$app/environment` is
  `$app/env`, and hook types come from `@sveltejs/kit/hooks`.
- Code under `src/lib/server/truenas/`, `src/lib/server/queries.ts` and `scripts/` must also run under plain
  Node (type stripping): use explicit `.ts` import extensions, relative imports (no `#lib`/`$app`), and only
  erasable TypeScript (`erasableSyntaxOnly` is on).
- Kubernetes deployment: kustomize-first, one `kustomization.yaml` per app directory, no
  `argocd.argoproj.io/sync-wave` annotations, PVCs without `storageClassName`, PodSecurity baseline
  (no `NET_RAW`). For any new cluster or environment, always ask which namespace and which exposure method
  (ClusterIP + cloudflared, Traefik Ingress, MetalLB) to use. Never assume either.

## Deployment (decided 2026-12-03)

- Runs on **`cluster-management`** (Omni), delivered by Argo CD from the GitOps repo **`kreove/k8s`**
  (local checkout `D:\Git projects\k8s`; read its `CLAUDE.md` and `docs/fleet-state.md` first). Manifests:
  `gitops/management-cluster/apps/remora/`, Application `gitops/management-cluster/applications/60-remora.yaml`.
  Changes go through git there, never `kubectl apply`.
- Namespace **`remora`**; exposed through **Traefik Ingress** at `https://remora.doman.dk` (LAN only,
  cert-manager `letsencrypt-prod-cloudflare`). The A record points at Traefik (10.2.110.65) in AD DNS.
- Image **`docker.io/kreove/remora:<version>`**, pinned by digest in `deployment.yaml`. Built in WSL
  (`Ubuntu-24.04` has Docker; Windows has none) from the committed tree:
  `git archive HEAD | wsl -d Ubuntu-24.04 -- docker build -t docker.io/kreove/remora:<version> -`.
  The user does `docker login` themselves.
- In the cluster Remora reaches file03 at `10.2.110.23` (same address as the NFS volumes). The API key is the
  Secret `remora/remora-secrets` (`truenas-api-key`), created with `tools/remora-secrets.sh` in the k8s repo.
- Cluster access: the `claude` Omni service account (key outside any repo); kubeconfig recipe in the k8s
  repo's `docs/fleet-state.md`.
