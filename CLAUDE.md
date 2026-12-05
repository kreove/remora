# Remora

Remora is a fast, self-hosted companion web UI for TrueNAS SCALE. Use `remora` as the name for the
repo, the container image, the Kubernetes app directory and the package name. In user-facing text,
describe it as "a companion UI for TrueNAS SCALE", and don't put "TrueNAS" in the product name or logo.

It talks to the TrueNAS middleware over the
versioned JSON-RPC 2.0 WebSocket API, through a small backend proxy. Full background, architecture and
phases: `docs/spec.md`. Read it before starting work. How to run it: `README.md`.

## Goal right now: phase 2, write operations (started 2026-12-03)

Scope decided with the user: **shares and apps first**. Snapshots, replication and the dataset editor come later.
After 0.2.0 the user picked replication status next; file03 has no replication, cloud sync or rsync tasks, so it
was folded into a Snapshots page (decided 2026-12-04). A replication section waits until a replication task exists.

- [x] Groundwork: read/write allowlists, a separate write connection with a scoped key, audit log
- [x] Entra ID sign-in (OIDC) built into Remora; one Entra group may make changes, everyone else is read-only
      (verified with Entra on 2026-12-04 on the dev server. App registration "Remora": client id
      1755b555-c4ba-4d13-92c9-508f0cbd7e29, tenant 4e3c0409-c42b-4a76-b3d0-39efc865cc6f, admin group "Remora Admins"
      9fad0600-dd2f-4517-a8c1-fa136155eef3; redirect URIs https://remora.doman.dk/auth/callback and
      http://localhost:5173 + 5174/auth/callback. The dev server runs on 5174 because the user's switchboard dev server
      holds 5173. `REMORA_DEV_USER=<name>` in `.env` bypasses sign-in on the dev server only)
- [x] Shares page: SMB and NFS shares, live; enable/disable, edit basic settings, create, delete
      (verified on file03 on 2026-12-04 through the UI, on `minivault/remora-scratch` only: SMB create, edit,
      enable via switch, delete; NFS refused bad path with TrueNAS's message, create, edit, delete. All audited;
      other shares untouched)
- [x] Apps page: state, version, upgrades, live; start, stop, upgrade (shows what the upgrade changes first)
      (verified on file03 on 2026-12-04 with the user's OK: Next Explorer stopped, started, and upgraded 3.1.0 -> 4.0.1
      with host paths snapshotted first; progress on the card and in the job tray; audit has started + ok.
      Upgrades go to the exact summary version, never send `values`; `config`/`notes` never fetched, job results
      never leave the server)
- [x] Entra client secret expiry warning (2026-12-05): `OIDC_CLIENT_SECRET_EXPIRES` (YYYY-MM-DD; read from the Entra portal, one secret, expires 2028-12-02, description `remora.doman.dk_2…`), `lib/secret.ts`, an admin-only banner from 45 days before, and a `/auth/error?code=secret` page when Entra answers `invalid_client` / AADSTS7000222 / 7000215 (`server/auth/errors.ts`). Built and checked on the dev server (banner shown with a date 20 days out, error page). Released as 0.7.3 on 2026-12-05 (image `sha256:64335b11…`, k8s commit 13e0e36) with `OIDC_CLIENT_SECRET_EXPIRES=2028-12-02` set in `deployment.yaml`; verified in the cluster that the live site hands an admin session `secretExpiresAt` = 2028-12-02 (the banner itself first appears 2028-10-18). The build workflow's `main` run was green (tests on Linux, image build, smoke test); the tag-triggered publish path first ran for 0.7.4, after the user added `DOCKERHUB_TOKEN` (see the capacity warning item). To renew: new secret in Entra, `tools/remora-secrets.sh cluster-management --replace`, then the new date in `deployment.yaml`
- [x] Pool capacity warning (2026-12-05; released as 0.7.4 the same day, **the first image published by CI**: tag `v0.7.4`, run green incl. login, overwrite guard and publish, image digest `sha256:0bf73759…` (CI's manifest), also tagged `0.7.4` by hand because the first tag run published it as `v0.7.4`: the workflow tagged with `github.ref_name`, now fixed to the version without the `v`, which is untested until the next tag; a stray `v0.7.4` tag remains on Docker Hub. Deployed 2026-12-05 (k8s commit bbf66ba, pinned `0.7.4@sha256:0bf73759…`): rollout fine, 36 mounts with only scratch `rw`, `/healthz` 200, and the live site shows the `vault` 96% banner to the signed-in admin. The `claude` kubeconfig had expired (24 h TTL): minted a new one with `omnictl kubeconfig` using `~/.config/omni/claude.env`): `lib/capacity.ts`, a banner on every page for each pool at 80% (amber) or 90% (red) used, linking to its tile on the Overview; same levels as the usage bar (`usageTone`). Checked on the dev server against file03: `vault` 96%, 2.50 TiB left, banner shown on Overview and Snapshots, `minivault` (31%) none
- [x] Release 0.2.0 to cluster-management (released 2026-12-04: tag `v0.2.0`, image digest
      `sha256:26cdf37e…`, k8s commit 7094d94. Verified: sign-in through Entra at https://remora.doman.dk, the
      user shown as "Can make changes", both TrueNAS connections up, unauthenticated API calls get 401. Writes
      from the cluster verified the same day on `minivault/remora-scratch`: SMB create (disabled, read-only,
      hidden), edit, enable, disable, delete, all five audited `ok` in the pod log; every other share identical
      before and after)
- [x] Snapshots page, read-only: periodic snapshot tasks (live), datasets no enabled task covers, and one
      dataset's snapshots with size and expiry (verified on file03 on 2026-12-04 on the dev server: task on `vault`,
      gaps `minivault` and `vault/media`, `vault` and `minivault/nvr_frigate` listed)
- [x] Released as 0.3.0 (Snapshots page) and 0.4.0 (durable audit log) on 2026-12-04
- [x] Durable audit log: `REMORA_AUDIT_FILE`, a 1 GiB Longhorn volume `remora-data` in the cluster, an admin-only
      Audit page (verified in the cluster on 2026-12-04: an SMB create and delete on `minivault/remora-scratch` wrote
      four entries to `/data/audit.jsonl`, which were still there and on the Audit page after a pod restart)
- [x] Snapshot create/delete (user's OK 2026-12-04 for both; verified on the dev server the same day on
      `minivault/remora-scratch`: "Snapshot now" created `manual-2026-12-04_16-30`, select + Delete removed it, four
      audit entries; a stale name gets 409, boot-pool 404, extra fields 400). No rollback, no clone
- [x] Dataset editor (user's OK 2026-12-04 for edit, create and delete; key roles `DATASET_WRITE` + `DATASET_DELETE`,
      added by the user the same day). Verified on file03 on 2026-12-04 on the dev server, on
      `minivault/remora-scratch` only: create `kid` (comment, quota, ZSTD, SMB type) and `kid/sub`; delete of `kid`
      refused while `sub` existed (409); edit of comment, quotas, reservation, compression, atime, read-only,
      snapdir and resetting them to inherit/none; `sub` deleted through the UI with the name typed back, then
      `kid`; eleven audit entries, no values in them. Filesystems only; create one filesystem under a parent (no
      encryption); delete only an empty one (no children, no snapshots, nothing from `pool.dataset.attachments`),
      never recursive or forced, never a pool. `.system` and `ix-*` datasets are refused. TrueNAS refuses a quota
      or refquota under 1 GiB (Remora checks it first); a child shows its parent's comment (comments inherit)
- [x] Files page, released as 0.7.0 on 2026-12-04, an Explorer-style file browser (asked 2026-12-04; user chose: real file operations **over NFS**,
      **admins only**). The TrueNAS API has `filesystem.listdir/stat/mkdir/setperm/chown` but no delete, rename,
      move or copy, and `filesystem.get/put` need FULL_ADMIN, so Remora works on `REMORA_FILES_ROOT`, a folder of
      NFS mounts mirroring /mnt (`src/lib/server/files.ts`, `file-ops.ts`, `/api/files/*`, `routes/(app)/files`).
      Verified in the cluster the same day on `minivault/remora-scratch` only: 15 mounts (14 `ro`, scratch `rw`),
      mkdir, upload (incl. 20 MiB), rename, copy, move, download, delete all audited; writes to the top level or a
      pool folder, and delete/rename of the scratch mount itself, refused; scratch left empty. Image digest
      `sha256:001af664…`, k8s commit 28e0dfa. Decisions made before it could be released:
      **scratch read-write, every other mounted dataset read-only** (user, 2026-12-04). Mounts are
      in-tree `nfs:` volumes in the k8s Deployment under `/files` (read-only ones with `readOnly: true`, enforced by
      the mount, not only by Remora), using file03's existing exports that already admit the cluster nodes
      (10.2.110.0/24 or everyone): media + 5 children, minivault/backups (+ /kubernetes), downloads, container-data
      (+ archived-data, arr-stack-data, kubernetes-data), virtualization. The user then asked for the rest read-only
      too (2026-12-04), so Remora created 21 read-only NFS shares (ids 38-58, hosts: the six node IPs, no user
      mapping; the originals are untouched): nvr_frigate, both pool roots, backups/{morpheus,vcenter,veeam},
      docker-data, iso_files, object-storage(+minio) on both pools' sides, vergeos(+datastore2),
      virtualization/{morpheus,xen,xen/*}, vsphere(+children). All 36 filesystems are mounted (verified in the
      cluster: 36 mounts, only scratch `rw`). A dataset created later has no export for the nodes and is not
      visible until one is made. Some folders are not readable by uid 1000 (e.g. vault/object-storage/minio gives
      "No permission"). Remora's pod runs as uid/gid 1000, which is
      `nfs_user:nfs_users` on file03, so no user mapping (never maproot root without asking). Scratch's export is NFS
      share id 37 (hosts: the six cluster node IPs, rw, created through Remora 2026-12-04); the dataset itself is
      `root:root 755` and needs its owner changed to nfs_user by the user (Remora's write key has no
      FILESYSTEM_ATTRS_WRITE). A pod whose NFS mount fails does not start, so check exports before a rollout.
      `REMORA_FILES_MOUNTS_ONLY=true` makes Remora write only inside mounted datasets and never rename, move or
      delete a dataset's own folder; `UV_THREADPOOL_SIZE=32` keeps a stuck mount from starving the server.
      Folder/selection zip download added after 0.7.0 (`zip.ts`: own streaming writer, no dependency, ZIP64; `FileStore.archive`, `GET /api/files/zip?dir=&name=`; checked with Windows tar.exe and Expand-Archive on a normal and a forced-ZIP64 archive, and the HTTP route in the dev browser; released as 0.7.1 on 2026-12-04, image digest `sha256:20600a9c…`, k8s commit 45df2f4; verified in the cluster: a scratch folder zipped through the live site (5 entries), a 332 MiB read of a zip of `minivault/iso_files` at ~42 MB/s through Traefik, an aborted download stops reading at once). Preview pane (Alt+P) added after 0.7.1: `previewKind`/`looksLikeText` in `lib/files.ts`, `downloadHeaders` in `file-http.ts` (`?preview=1` embeds images/audio/video as attachments; svg only ever embedded; PDF is served inline WITHOUT the sandbox CSP, which stops browsers' PDF viewers; verified a PDF renders in the pane), `FilePreview.svelte`; previews audited as `files.preview`, deduped 10 min; not yet released. File permissions and owner (user's OK 2026-12-05: through TrueNAS, with a confirmed recursive option): `file-permissions.ts`, `POST /api/files/permissions` (setperm, or chown when only owner/group change; jobs), `GET /api/files/info` (filesystem.stat on the read key), `PermissionsEditor.svelte` in the Properties dialog; verified on file03 on 2026-12-05 on files inside `minivault/remora-scratch` only (role `FILESYSTEM_ATTRS_WRITE` added by the user; a write connection that logged in before the role was added gets `[EACCES] Not authorized` until it reconnects): mode change, owner-only change (mode untouched), recursive apply (all four items, inside the dataset), an unknown owner fails the job with TrueNAS's message, the dialog's Apply, confirmation and Cancel; every job audited requested/started/ok or failed. Released as 0.7.2 on 2026-12-05 (with the preview pane): image digest `sha256:3ae72139…`, k8s commit f73b2fe; verified in the cluster on scratch: previews of PNG, SVG (as a picture, never script), PDF (rendered by the browser's viewer through Traefik), text and HTML-as-text, and a permission change through the dialog and its restore, all audited

### Phase 2 safety rules

- **No write without sign-in.** If OIDC is not configured, the writer refuses every write (`writer.ts`).
  Writes need a signed-in member of the admin group and a same-origin POST.
- **Two keys, two connections.** Reads use the read-only key (`TRUENAS_API_KEY`, user `remora-reader`, privilege
  `Remora reads` = READONLY_ADMIN). Until 2026-12-04 that key was by mistake a `truenas_admin` (FULL_ADMIN) key; check
  any new key with `auth.me` before using it. Writes use a separate key
  (`TRUENAS_WRITE_API_KEY`, user `remora-writer`, group `remora-writers`, privilege `Remora writes`) with only
  `SHARING_SMB_WRITE`, `SHARING_NFS_WRITE`, `APPS_WRITE` (TrueNAS adds `CATALOG_WRITE` with it), and since 2026-12-04
  `SNAPSHOT_WRITE` + `SNAPSHOT_DELETE`, and (once added) `FILESYSTEM_ATTRS_WRITE` for file permissions (it would also allow setacl, acltemplate changes and set_zfs_attributes: none are listed; `stripacl` and `traverse` are never sent). `SNAPSHOT_WRITE` would also allow `pool.snapshot.rollback` in TrueNAS: keep
  it off the allowlist. `DATASET_WRITE` likewise allows rename, set_quota, change_key, promote, lock/unlock and
  more: only `pool.dataset.create`, `update` and `delete` are on the list (`DATASET_DELETE` for the last). Never
  root, never a full admin.
- **Named write methods only.** `src/lib/server/truenas/allowlist.ts` lists every write method by name. Add one
  only together with the feature that needs it, after checking its effect on the pinned API version. Anything
  outside shares, apps, snapshot create/delete and dataset create/update/delete (pools, rollback, rename,
  encryption, users, system settings) needs the user's OK first.
- **Every write is audited** (`audit.ts`): who, what, which object, outcome. Never log call parameters. (One deliberate exception: a permission change records the new mode and owner in the target, because who set what is the point of that entry and neither is a secret.)
  The writer records `requested` before each call and refuses the change if that entry can't be written to
  `REMORA_AUDIT_FILE`; keep it that way. TrueNAS also keeps its own record of `remora-writer`'s calls for 7 days.
- **File changes are audited like TrueNAS changes** (`FileOps`: `requested` first, refused if the audit log
  can't be written, then `ok`/`failed`; names only, never contents). Nothing is overwritten, folders holding
  another mounted dataset are never deleted or moved, symlinks are never followed, pools and the root are never
  changed, only images/pdf/text/audio/video are ever shown inline. Never relax these without asking. Testing the
  Files page on file03 needs a mount of `minivault/remora-scratch` only.
- **Testing against file03:** create and change things only inside the dataset `minivault/remora-scratch`
  (created by the user) and shares on it. Never touch other shares. **Apps have no scratch equivalent:** develop
  against fixtures and the fake server, and ask the user before every start, stop or upgrade of a real app.

## Phase 1: read-only live dashboard (done)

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

The user signed off on phase 1 on 2026-12-03 and started phase 2.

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
- **Jobs are visible per session.** `core.get_jobs` returns, for a non-FULL_ADMIN session, only the jobs that same
  session started. The read-only key sees no jobs at all (not even system jobs), so the hub reads jobs through the
  write connection: Remora's own actions only. If that connection reconnects mid-job, the writer audits the job's
  outcome as `unknown`. Scrubs, replications etc. are visible only to full admins, so Remora does not show them.
- Release and API version differ: file03 runs 25.10.8 and its newest API is still v25.10.5. The newest API
  version is read from the unauthenticated `/api/docs/` index (`apiversions.ts`), not from `system.info`.
- Snapshots: listing all of file03's 339 snapshots takes ~13 s; one dataset's ~1 s, so Remora asks per dataset.
  `pool.snapshot.query` refuses `extra.retention` without a `limit` (or an id filter), and always adds the
  dataset's `org.freenas:*` user properties, which the hub drops. A snapshot's `used` is only what it alone
  holds; snapshots that share space can each show ~0 B while together holding hundreds of GiB (`usedbysnapshots`).
- **Dataset queries:** `~` filters are Python `re.match`, anchored at the start, so a substring search needs `.*` in
  front (`datasetFilters`). `count: true` ignores the filters and counts every dataset, so counting matches or
  descendants means listing `select: ['id']` and taking the length (`datasetCountQuery`, `datasetDescendantsQuery`).
  Both bugs hid behind the fixture engine until it was made to behave the same way. A dataset's comment is under
  `user_properties.comments` (query with `retrieve_user_props: true`). `pool.dataset.attachments` lists shares, apps
  and so on that use a dataset (read key may call it); `pool.dataset.snapshot_count` is cheap. A name that doesn't
  exist makes those two fail obscurely, so check it with the dataset query first.
- `replication.query` returns `encryption_key` and `ssh_credentials`: never select them. There is no
  `core.get_events` on the versioned endpoint, and the read key may not subscribe to `zettarepl.state`.

## Development target

- Primary test box: `file03`, a TrueNAS SCALE file server with pools `vault` and `minivault`.
  It runs TrueNAS **25.10.8**; its newest API version is **v25.10.5** (endpoint `/api/v25.10.5`; the format
  is `vYY.MM.P`, not `vXX.Y`).
- Reads use a **read-only API key** from `TRUENAS_API_KEY`, writes a scoped key from `TRUENAS_WRITE_API_KEY`
  (see the phase 2 safety rules), with `TRUENAS_HOST` for the host. Keep them in `.env` (gitignored). Never
  commit a key, and never log it.
- file03 has the default self-signed certificate (CN=localhost). It is pinned with
  `TRUENAS_TLS_FINGERPRINT` (`npm run tls:fingerprint`). That certificate expires 2027-01-30; after
  TrueNAS renews it, update the fingerprint. Remora reads the expiry from the certificate on connect
  (`TrueNASConnection.certificate`) and shows a banner and a sidebar line from 30 days before (`certificate.ts`;
  verified on the dev server 2026-12-04 against file03: read 2027-01-30, 57 days).
- Never call a method that changes state outside the phase 2 rules above. If one seems needed, stop and ask.
  The proxy enforces this with the allowlists in `src/lib/server/truenas/allowlist.ts`.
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
  The user does `docker login` themselves. Since 2026-12-05 `.github/workflows/build.yml` also tests and builds every push
  and, on a `vX.Y.Z` tag, publishes the image and prints the digest line to pin, **once the user adds the repository
  secret `DOCKERHUB_TOKEN`** (never ask for or handle the token; without it a tag run builds and smoke-tests only).
  It never overwrites a published tag, so an image pushed by hand stays the one that exists.
- In the cluster Remora reaches file03 at `10.2.110.23` (same address as the NFS volumes). The Secret
  `remora/remora-secrets` holds `truenas-api-key`, `truenas-write-api-key`, `oidc-client-secret` and
  `session-secret` (generated, kept on `--replace`). The user creates and updates it with
  `tools/remora-secrets.sh` in the k8s repo; the script needs `KUBECONFIG=~/.kube/omni-claude.yaml`, because
  there is no default kubeconfig on the dev machine. The OIDC issuer, client id and admin group are plain env
  vars in `deployment.yaml`.
- Since 0.4.0 the Deployment mounts the Longhorn volume `remora-data` (`pvc.yaml`, `storageClassName: longhorn`
  because cluster-management has no default StorageClass; the user agreed to this exception to the PVC rule)
  and uses `strategy: Recreate`, so each deploy has a few seconds of downtime.
- From Git Bash, `kubectl exec` paths need `MSYS_NO_PATHCONV=1`, or `/data/...` becomes `C:/Program Files/Git/data/...`.
- Cluster access: the `claude` Omni service account (key outside any repo); kubeconfig recipe in the k8s
  repo's `docs/fleet-state.md`.
