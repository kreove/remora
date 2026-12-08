# Remora

Remora is a fast, self-hosted companion web UI for TrueNAS SCALE. Use `remora` as the name for the
repo, the container image, the Kubernetes app directory and the package name. In user-facing text,
describe it as "a companion UI for TrueNAS SCALE", and don't put "TrueNAS" in the product name or logo.

It talks to the TrueNAS middleware over the versioned JSON-RPC 2.0 WebSocket API, through a small backend
proxy. Full background, architecture and phases: `docs/spec.md`. Read it before starting work. How to run
it: `README.md`. The history of how each feature was verified is in git (`git log`, the `vX.Y.Z` tags).

## Status (2026-12-06)

Phase 1 (read-only live dashboard) was signed off 2026-12-03; phase 2 (write operations) started that day.
**Released and running: 0.27.3** (server setup names each API key after its user, because TrueNAS wants key names unique server-wide; deployed 2026-12-08, image pinned `0.27.3@sha256:aa5ebb6a…`, k8s commit f622a8f, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, `/api/servers` 401, `/data` files kept; **whether file02 can now be added is not yet known**). Before it, 0.27.2 (the server setup asks for a privilege's group by gid, checks which group it landed on and deletes it if wrong, because TrueNAS 27.0 reads gids; deployed 2026-12-08, image pinned `0.27.2@sha256:22b1aebb…`, k8s commit cc53b05, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, `/api/servers` 401, `/data` files kept; **file02 still has the two mis-attached privileges `Remora reads` and `Remora writes` until the user deletes them; whether the setup now works there is not yet known**). Before it, 0.27.1 (the server setup waits and retries when TrueNAS does not yet see the new membership, explains a persistent refusal, and audits failed attempts; deployed 2026-12-08, image pinned `0.27.1@sha256:0c63c4ee…`, k8s commit a3a3502, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, `/api/servers` 401, `/data` files kept; **whether this fixes the file02 key refusal is not yet known**). Before it, 0.27.0 (set a new server up from an administrator's login: users, groups, privileges and API keys created on the target, login never kept; deployed 2026-12-07, image pinned `0.27.0@sha256:52509ff8…`, k8s commit d801ba6, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged (roots rw, four pins ro), `/servers`, `/fleet`, `/zfs` 303 and `/api/servers` and a POST to it 401 unauthenticated, `/data` files kept, log `servers: /data/servers.json (0 added)`; **the setup has only been run against a local TLS stand-in and the fake server, never against a real TrueNAS: the first real use is still to come**). Before it, 0.26.0 (support for several TrueNAS servers: Servers page, header switcher, All servers page, per-server alerts, history and audit stamp; deployed 2026-12-07, image pinned `0.26.0@sha256:be50dbf8…`, k8s commit 1898bd8 (also adds `REMORA_SERVERS_FILE=/data/servers.json`), `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged (roots rw, four pins ro), `/zfs`, `/fleet`, `/servers` 303 and `/api/fleet`, `/api/servers` 401, POST `/api/servers` 403 unauthenticated, `/data` files kept (the v1 `notify.json` loaded; it becomes v2 at its next write), log says `servers: /data/servers.json (0 added)`; **no second server has been added yet, and none has ever been tried against a second real box**). Before it, 0.25.0 (the sidebar menu with an icon per page and four collapsible groups; deployed 2026-12-07, image pinned `0.25.0@sha256:586bab8f…`, k8s commit e690ae4, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged (roots rw, four pins ro), `/zfs` and `/notifications` 303 and `/api/notifications` 401 unauthenticated, `/data` files kept; the menu itself was checked on the dev server, not on the live site while signed in). Before it, 0.24.0 (email alerts for hot disks, disk errors and dataset quotas, a scrub schedule editor on the ZFS page, README and MIT licence; deployed 2026-12-07, image pinned `0.24.0@sha256:1a1f569c…`, k8s commit 89b9ba4, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged (roots rw, four pins ro), `/zfs` 303 and the scrub and scrub-schedule POSTs 403 unauthenticated, `/data` files kept; **the new Disks and Dataset quotas kinds are OFF in the live notification settings until the user ticks them**; no scrub schedule has been changed from the live site, only from the dev server on `minivault`). Before it, 0.23.0 (Network page, five more notification event kinds (pool forecast, network link, certificates, app updates, snapshot tasks) and the weekly summary email; deployed 2026-12-07, image pinned `0.23.0@sha256:ffb119b2…`, k8s commit 32a32ce, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, `/network` and `/notifications` 303 and their APIs 401/403 unauthenticated, the existing `/data/notify.json` loaded fine; **the new kinds and the weekly summary are OFF in the live settings until the user ticks them on the Notifications page**). Before it, 0.22.0 (email notifications on a new Notifications page, an NFS clients table on the System page, delete for periodic snapshot tasks, phone-width layout fix; deployed 2026-12-07, image pinned `0.22.0@sha256:40df0864…`, k8s commit 8039cfe (also adds `REMORA_NOTIFY_FILE=/data/notify.json`), `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged (roots rw, four pins ro), `/notifications` 303 and `/api/notifications` 401 unauthenticated, write connection up; `/data/notify.json` is created when the user first saves settings; **the user then set up the mail server on the Notifications page (2026-12-07) and the test message arrived in their inbox; no real problem has been mailed yet**). Before it, 0.21.0 (start, stop and restart for the SMB and NFS services on the System page; deployed 2026-12-07, image pinned `0.21.0@sha256:49c53e32…`, k8s commit f9cabfc; **the user then tested start, stop and restart on SMB and NFS live: all worked**). Before it, 0.20.0 (System page: services and update status; usable space on the Overview and ZFS pool headers; deployed 2026-12-07, image pinned `0.20.0@sha256:e85fca4d…`, k8s commit e0fa881, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, `/system` 303 unauthenticated, space history file kept across the restart). Before it, 0.19.0 (start/stop scrub, usable space in the pool-full banner, closable banner; deployed 2026-12-07, image pinned `0.19.0@sha256:fd88743e…`, k8s commit 4e7a15f, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, unauthenticated scrub call 401, write connection up after `POOL_WRITE` was added; no scrub has been run from the live site, only from the dev server on `minivault`). Before it, 0.18.0 (Space page; deployed 2026-12-07, image pinned `0.18.0@sha256:21b264ed…`, k8s commit ce3c219 (also adds `REMORA_SPACE_FILE=/data/space.jsonl`), `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, `/space` 303 unauthenticated, first sample written to `/data/space.jsonl`; the forecast needs 3 samples over 2 days, the 30 day change about three weeks). Before it, 0.17.1 (charts follow the pointer and no longer overlap; deployed 2026-12-06, image pinned `0.17.1@sha256:bd8edb6f…`, k8s commit 66f1b74, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, unauthenticated API 401). Before it, 0.17.0 (Monitoring page; deployed 2026-12-06, image pinned `0.17.0@sha256:1648e60c…`, k8s commit 17a094d, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged (roots rw, four pins ro), unauthenticated calls 401/303, `/monitoring` serves live data). Before it, 0.16.0 (ZFS page, GiB/TiB sizes and quota alert levels, install progress; deployed 2026-12-06, image pinned `0.16.0@sha256:3e2cfa71…`, k8s commit 80f8378, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged (roots rw, four pins ro), unauthenticated calls 401, `/zfs` serves live data). Before it, 0.15.0 (install apps from the TrueNAS catalog; deployed 2026-12-06, image pinned `0.15.0@sha256:84bf8421…`, k8s commit eb9fb7b, `Synced Healthy`, `/healthz` 200, pod 0 restarts, mounts unchanged, unauthenticated catalog/install calls 401; no app installed yet). Before it, 0.14.0 (app restart, update images, roll back, delete, app Storage list; k8s 15ec3a6), and 0.13.0 (create and edit periodic snapshot tasks, collapsible dataset tree, writable list, group management, ACL name picker, mirror-mounted Files page) at https://remora.doman.dk on `cluster-management` (deployed 2026-12-06, image pinned `0.13.0@sha256:fe5696e9…`, k8s commit ed843cf; rollout fine, `Synced Healthy`, `/healthz` 200, the four pins `ro`, write connection up with `SNAPSHOT_TASK_WRITE`). **Which datasets the Files page may change is the writable list** (`/data/settings.json`, edited by the user in the dataset editor; at the 0.13.0 deploy it held scratch, downloads, `vault/media*` and `minivault/container-data/kubernetes-data*`); the mounts are the pool roots read-write plus four read-only pins (see "The writable list"). The `vergeos` exports and the `arr-stack-data` clone were deleted on file03 by the user after 0.12.2, so a walk now reaches 34 of 36 datasets (`vergeos` shows as an empty folder, `datastore2` is `mounted: NO`).

What exists, all live against file03 and verified there (writes only on `minivault/remora-scratch`):

- **Menu** (released in 0.25.0, deployed 2026-12-07): the sidebar has an icon for every page and four collapsible groups under Overview: Storage (Datasets, Space, ZFS, Shares, Snapshots, Files), Health (Monitoring, Alerts, Jobs), Server (System, Network, Apps), Admin (Users, Notifications, Audit; admins only). The groups and icons are data in `lib/nav.ts` (`buildNav`, pure and tested) and `lib/icons.ts` (hand-drawn 24x24 SVG paths, no icon library; drawn by `components/Icon.svelte`). Which groups are closed is kept in the cookie `remora_nav` (a JSON list of group ids, set by the browser, read in `+layout.server.ts`, so the server draws closed groups closed and there is no flash); the group of the page you go to opens by itself (`openGroupFor`, also during setup so a reload of a page in a closed group is drawn open); a closed group shows the sum of its badges on its header; closed links leave the tab order (`visibility: hidden`). On a phone (760 px) there are no headers: one sideways-scrolling row with icons. Checked in the browser: dark and light, phone width (no horizontal overflow), collapse, reload, the cookie at the server.
- **Several TrueNAS servers** (released in 0.26.0, deployed 2026-12-07; verified on the dev server against file03 registered twice plus an unreachable host, never against a second real box**): the server from the environment (TRUENAS_HOST and the two keys) is the **primary**, id `primary`, and what every address without a server means, so bookmarks, probes, the sign-in flow and the cluster's mounts are unchanged. Others are added by an admin on the **Servers** page (`/servers`, `REMORA_SERVERS_FILE`, cluster: `/data/servers.json`, mode 0600) and live under **`/s/<id>/…`** (`/s/nas2/zfs`; `/s/primary/…` also works). **How a request finds its server:** `src/hooks.ts` `reroute` strips `/s/<id>` so every page and API route exists once; `hooks.server.ts` reads the prefix, 404s an unknown id, decides access on the path without it and runs the request inside `runWithServer(id, …)` (`server/context.ts`, an `AsyncLocalStorage`), so the existing `getServices()`/`getHub()`/`getWriter()` return that server's services at all ~60 call sites; `src/hooks.client.ts` patches `window.fetch` so a call to `/api/…` from a page at `/s/nas2/…` goes to `/s/nas2/api/…` (two tabs on two servers can never act on each other's server; `lib/live.svelte.ts` does the same for the event stream; `lib/href.ts` and `serverPath()` prefix links; `beforeNavigate` in the layout puts an unprefixed navigation back on the current server). Pure helpers in `lib/servers.ts` (`PRIMARY_ID`, `validServerId`, `splitServerPath`, `serverPath`, `pathAfterSwitch`). **Registry** in `server/instance.ts` (`getRegistry`, `syncServers`, `getServicesFor`, `listServers`, `allServices`, `hasServer`): one `Services {id, hub, writer}` per server, each with its own read and write connection, `SpaceHistory` (primary: `REMORA_SPACE_FILE`; others `space-<id>.jsonl` beside it) and audit stamp; adding, changing or removing a server connects, reconnects or stops it without a restart (the store's `onChange`). **Keys:** `server/servers-store.ts` (`ServersStore`; keys write-only, `view()` never has them, changes audited as `remora.settings` "change servers" with `requested` first and the server id and field names only; max 20; duplicate id or host refused, the primary's host too). **Check before saving:** `server/server-check.ts` (`checkServer`: pinned API version served? read key logs in? `auth.me` roles; warns when the read key can change things or the read and write keys are one user; stops at the first failure) and `readCertificate` (reads the certificate unverified so the admin can compare the fingerprint with TrueNAS and pin it; empty fingerprint = must chain to a trusted authority; no `TRUENAS_TLS_INSECURE` for added servers). `POST /api/servers` actions `check`, `certificate`, `add`, `update`, `remove` (typed id) need an admin and a same-origin POST because they make Remora connect to the host typed in (**an admin can point it at any host:port: acceptable for admins, never open this to read-only users**); an add or an edit that touches host, fingerprint or keys must pass the check unless `skipCheck`. A server must serve the pinned API (`/api/v25.10.5`); an older TrueNAS shows as not usable. **Audit:** `AuditEntry.server` is set by `Writer` (option `server`) for every server except the primary, so old lines and the primary's stay as they were; the Audit page shows it as a badge. **Alerts:** one `Notifier` per server (`makeNotifier`, `NotifyHandle.notifierFor`, `.notifier` = the current request's server), sharing one settings file and SMTP password; `NotifyStore` file is now **version 2** (`servers: {id: {active, baselined, lastWeekly}}`, version 1 reads as the primary), `forServer(id)` gives a watcher its own memory, `forget(id)` drops a removed server's, ticking a kind or switching on resets every server's baseline; a new server's first check only records what is wrong; messages already name the server (`[Remora] <hostname>: …`); the Entra secret condition is reported by the primary's watcher only; the weekly summary and message log are per server (the page says which). **Primary only:** Files (NFS mounts of the primary's datasets), the writable list and the read-only NFS export (`primaryOnly()` in `instance.ts` refuses them with 404 for another server; `getFiles()` is null there; the Files nav entry is hidden; the page says why). **Pages:** `/fleet` ("All servers", from `lib/fleet.ts` `toFleetServer` over each hub's snapshot, no extra TrueNAS calls; `GET /api/fleet`), a server switcher in the header (`ServerSwitcher.svelte`, a full page load per switch so no state carries over, lands on the same section), banners in the layout for the other servers' notices (closable per server and note, `remora.fleet.dismissed`), menu entries "All servers" (only with several servers) and "Servers" (admins). **Known limits:** all servers share one sign-in and one admin group; added servers have no `/data/settings.json` writable list or Files; their `/healthz` is the primary's; removing a server keeps its space history file. **Deploying:** set `REMORA_SERVERS_FILE=/data/servers.json` in `deployment.yaml` (k8s repo) and redeploy; nothing else changes for file03.
- **Setting a new server up from an administrator's login** (user's OK 2026-12-07; released in 0.27.0, deployed 2026-12-07; verified against a local TLS stand-in for TrueNAS (not TrueNAS) and the fake-server tests, never against a real TrueNAS**): in the add-server flow an admin can choose "Set it up for me" instead of pasting keys: they give a TrueNAS administrator's user name and password (and a one-time code if that account has two-factor), tick which features the write user is for, press "Show what would be created" (reads only) and then "Create the users and add the server". Remora creates, on the target, the groups `remora-readers` / `remora-writers`, the users `remora-reader` / `remora-writer` (no password, `/usr/sbin/nologin`, `/var/empty`, no home, no SMB, own primary group plus the group above), the privileges `Remora reads` (= `READONLY_ADMIN`) / `Remora writes` (the roles of the ticked features) given to those groups, and an API key for each user (named `remora-<timestamp>`), saves the keys in `servers.json`, then tries them (`checkServer`) before keeping the server. **Credential handling:** the password and code are read only from the POST body (`readSetup` in `routes/api/servers/+server.ts`), used by one `BootstrapSession` (`server/truenas/bootstrap-session.ts`: no reconnect or retry, `auth.login_ex` with PASSWORD_PLAIN and `OTP_TOKEN` for two-factor, refuses `ws://` and `tls.insecure`, checks the pinned fingerprint (or the trust chain) before sending, closes with `auth.logout`) and then dropped: never stored, logged, audited, returned, or in an error text (a refusal says only "The administrator name or password was not accepted." for every failure); at most **5 administrator logins per Remora user per 10 minutes** (429), because repeated wrong passwords can lock the TrueNAS account. **Its own allowlist:** `BOOTSTRAP_METHODS` in `allowlist.ts` (`auth.login_ex`, `auth.login_ex_continue`, `auth.logout`, `auth.me`, `core.ping`, `system.info`, the four `*.query` reads, and only `group.create`, `user.create`, `privilege.create`, `api_key.create`, `api_key.delete`); none is on the read or write list (a test asserts it), `MethodNotAllowed(…, 'setup')` otherwise. **Rules (`lib/server-setup.ts`, pure, `planSetup`):** the administrator must hold `FULL_ADMIN` or `ACCOUNT_WRITE` + `PRIVILEGE_WRITE` + `API_KEY_WRITE`; **nothing that exists is ever changed**: a missing group, user or privilege is created, an existing one is reused (only a new key is added) and an existing object that is not what Remora would make blocks everything with the reason (a non-local or built-in user, a user not in its group, a privilege holding roles Remora never gives (read side: anything but `READONLY_ADMIN`/`*_READ`; write side: roles outside `WRITE_SETS` and the ones TrueNAS adds itself), a privilege given to another group); a reused write privilege that lacks picked roles only warns. **Write feature sets** (`WRITE_SETS`): shares, apps, snapshots + tasks, datasets, file permissions, scrub schedules (`POOL_SCRUB_WRITE`) on by default; starting/stopping scrubs (`POOL_WRITE`) and sharing accounts (`ACCOUNT_WRITE`) off by default with a warning on the tick box because those roles can do far more than Remora asks; no ticks = no write user. **Keys can't be read back from TrueNAS**, so: keys are made last (after all groups, users and privileges), the new keys are tried and the server saved *inside* the open session (`runSetup(..., commit)`), and if anything fails after a key exists the keys this session made are deleted again (`api_key.delete`, audited); if even that fails the error names the key to delete in TrueNAS. **Audit:** every creation and key deletion is its own entry (`group.create`, `user.create`, `privilege.create`, `api_key.create`, `api_key.delete`; `requested` first, the step is not taken if that can't be written) with `server` = the new id and the target "… on <host> (as administrator <name>)"; no password, key or code. **Not done:** re-creating keys for an existing server (the Edit form still takes pasted keys; removing and re-adding with the setup does it, reusing everything and only making new keys), and anything on the primary server. **First real use (file02, `file02.ad.doman.dk`, 2026-12-07 23:32 UTC):** the setup created all groups, users and privileges, then TrueNAS refused the first `api_key.create` with `[EINVAL] api_key_create: User lacks privilege role membership.` (a second after the privileges were made; nothing saved in Remora, so the objects stayed on file02 and a retry reuses them and only makes keys). The cause was **not established**: file03's Remora users have exactly the same shape (own primary group plus `remora-readers`, roles resolved), so the likeliest cause is TrueNAS not yet seeing the new membership, but that is unproven. Fixed afterwards (released in 0.27.1): `api_key.create` is retried up to 6 times, 3 s apart, on that error only; if it persists the error says what TrueNAS reports for the user (roles, group ids, the privilege's groups) and whether the membership looks right (`describeMembership`); and every failed attempt, including ones that stop before creating anything (refused login, a blocked plan, a failed preview), is now recorded in the audit log as `remora.setup` `failed` with the reason (`auditSetupFailure`), because such attempts left no trace before, which is why the first file02 error could not be found. **Root cause found afterwards (file02 runs TrueNAS 27.0.0-RC.1, read from its `midclt` output):** TrueNAS 27.0 reads `local_groups` of a privilege as **gids**, although the 25.10 API text says ids. Remora sent the group's *id* (111 and 113), so `Remora reads` was attached to the built-in group `messagebus` (gid 111) and `Remora writes` (with ACCOUNT_WRITE and POOL_WRITE among its roles!) to the built-in group `consul` (gid 113), the new users had no roles, and the key was refused for that reason, not because of a delay (the 0.27.1 retry could never have helped). The preview was right to say blocked. The user must delete or correct those two privileges on file02 (they grant roles to built-in service groups). **Fix (released in 0.27.2):** `makePrivilege` in `server-setup.ts` asks by **gid first** (the group's gid is read with `group.query` after creating it, or taken from the existing group), reads which group the answer says the privilege was given to, keeps it only if that is exactly Remora's group, otherwise deletes it at once (`privilege.delete`, now on the setup allowlist, only for a privilege this same session just made) and tries the id; if neither lands on Remora's group nothing is left behind and the setup stops (or, if the delete fails, tells the person which privilege to delete now and which group it feeds). The preview now says which group an existing privilege really goes to (`localGroupNames`). **Next failure on file02 (2026-12-08 07:44 UTC, with 0.27.2):** the privileges were now attached correctly and the reader key was made, then the writer key failed with `[EINVAL] api_key_create: name must be unique`: **TrueNAS wants API key names unique on the whole server, not per user**, and both keys were named `remora-<timestamp>`; the cleanup deleted the reader key again (audited), so nothing was left but the correct groups, users and privileges. Fixed (released in 0.27.3): the name is `<user>-<timestamp>` (`remora-reader-20261208074444`), and the test stand-in now enforces unique key names like TrueNAS. **Lesson:** make the stand-in enforce every uniqueness rule the real thing has. **Lesson:** a version difference in what a parameter means can silently grant roles to the wrong group: always read back what an identity-granting call attached, and test against a stand-in with a built-in group whose gid equals Remora's group id. **Still to learn:** whether setup now works on file02 after the user removes the two privileges; ask the user how it went, and check the roles on the Servers page afterwards (the check shows the read key's user and flags a read key that can change things).
- **Overview** (pools, throughput, ARC, alerts), **Datasets** (a collapsible tree like TrueNAS's: pools open, their children closed, a count of what is below, Expand all/Collapse all, the open state remembered in the browser (`remora.datasets.open`), search that opens the way to each match; the whole list is loaded once and drawn virtualized, `lib/dataset-tree.ts`; editor: edit, create, delete, and a "+" per row for a child),
  **Alerts**, **Jobs** (tray + page), Ctrl+K palette.
- **ZFS** (read-only, all signed-in users; released in 0.16.0; a scrub schedule can be created and edited since 0.24.0, see "Scrub schedule limits"): per pool the health and notes worth a look (errors, no scrub scheduled, old scrub,
  no redundancy, `sync=disabled`), last scan, scrub schedule, vdev tree with each disk's model, size, temperature, error counters and bytes
  read/written, pool properties (ashift, autotrim, dedup table, fragmentation), where the space goes, and the root dataset's settings with where each
  comes from. Code: `lib/zfs.ts` (types, `poolNotes`), `server/zfs.ts` (shaping), `hub.zfs()`, `routes/(app)/zfs`. Reads, plus start/stop scrub (see "Scrub limits"); new read methods
  `pool.scrub.query`, `disk.query` (selected fields in `DISK_FIELDS`: **never** serial, lunid, identifier or zfs_guid) and `disk.temperatures`. Read fresh on
  each load (a part that fails is listed under `problems`, the rest still shows). Checked live against file03 (both pools, 9 disks).
- **System** (read-only, all signed-in users; released in 0.20.0): which services run (`service.query`: SMB, NFS, SSH, FTP, iSCSI, NVMe-oF, SNMP, UPS on file03; fields `id, service, enable, state` only),
  whether each starts at boot, how many enabled shares need it, and notes (stopped but shares need it = red; stopped but set to start at boot, or running but not set to start at boot = amber), TrueNAS's
  update status (`update.status`, `update.config`: train, profile, newer version, auto-check; file03 is on 25.10.8, Goldeye/GENERAL, no update) and, since 0.22.0, a table of the connected NFS clients (`nfs.get_nfs4_clients` / `nfs.get_nfs3_clients`, read key: host name, IP, NFS version, open files and how many for writing, locks, last check-in, callback state; **never the open file names or lock owners TrueNAS also returns**, a test checks that; 17 on file03: the cluster nodes, hypervisors and two Plex hosts). **SMB sessions cannot be listed: the 25.10 API has no `smb.status`/session method in the schema** (checked 2026-12-07). Code: `lib/system.ts`,
  `server/system.ts`, `hub.system()`, `routes/(app)/system`. Reads (six read methods on the allowlist, all open to READONLY_ADMIN) plus the SMB/NFS start/stop/restart controls (see "Service control limits"); no update install. The app shell scrolls its menu sideways on a phone and no page is wider than the screen (checked at 375 px for every page, 2026-12-07).
- **Space** (read-only, all signed-in users; released in 0.18.0): per pool what is used and left **for data** (the root dataset's
  `used` + `available`, after RAIDZ parity and ZFS's reserve; `vault` is 48.9 of 50.7 TiB usable, 1.87 TiB left, while the pool's raw figure says 96% and 2.50 TiB
  free: the raw numbers include parity, so the overview banner's "left" overstates), what snapshots and reservations hold, the biggest datasets by what each
  holds itself (`used` minus `usedbychildren`, so rows add up to the pool's used and no byte counts twice), a chart of used space over time, 7 and 30 day change
  per dataset and a straight-line forecast (least squares over the last 30 days, needs 3 samples over 2 days) of when the usable space runs out. **TrueNAS keeps no
  history of pool usage** (its reporting graphs have none), so Remora records its own: `SpaceHistory` (`server/space-history.ts`), one JSON line per sample in
  `REMORA_SPACE_FILE` (cluster: `/data/space.jsonl`; unset = memory only), a sample at most every 6 h (the hub checks every 30 min and when the page is read),
  400 days kept. Code: `lib/space.ts` (types, `forecast`, `changeOver`), `server/space.ts` (`toSample`, `toSpace`), `hub.space()`, `spaceDatasetsQuery`,
  `routes/(app)/space`. Reads only (`pool.dataset.query`), no new method, no write. Checked live against file03 (both pools); the forecast and chart were
  checked with a synthetic 20-day history in a throwaway dev file; the real history started recording at the 0.18.0 deploy (2026-12-07).
- **Monitoring** (read-only, all signed-in users; released in 0.17.0; TrueNAS calls it Reporting): history for the last hour, day, week,
  month or year of CPU (total, optional per core), CPU temperature, memory available, ZFS cache (ARC) size, load, traffic per network interface, I/O per disk
  and disk temperatures (hottest, average, coolest), plus a row of "right now" tiles and a per-disk table. Code: `lib/reporting.ts` (types, bucketing, axis
  ticks, formatting), `server/reporting.ts` (which graphs to ask for, shaping), `hub.reporting(range, group)` (graph index cached 10 min, data 20 s),
  `GET /api/reporting?range=&group=system|network|disks`, `lib/components/LineChart.svelte` (SVG, crosshair + one tooltip, legend, table view, arrow keys),
  `routes/(app)/monitoring`. Read methods `reporting.netdata_graphs` and `reporting.netdata_get_data` (with `aggregate` for real min/mean/max). Facts learned
  on file03: TrueNAS's disk graph identifiers contain the **serial number** (`sdc | Type: HDD | Model: … | Serial: …`): used only to ask, never sent to the browser
  (a test checks the output has no serial); data comes back as ~3000 points per range (1 s for an hour), so the server averages it onto 240 buckets on one shared
  time grid; disk temperatures are sampled every 5 minutes, so short gaps are bridged (`bridgeGaps`); an SSD without a sensor reports 0 °C, treated as no
  reading; interface graphs are kilobits/s and disk graphs KiB/s (converted to bit/s and B/s); a year of data takes ~6 s to read, so the page loads the three
  groups in parallel. Colours: the validated categorical order from the dataviz skill, checked against the app's light and dark surfaces.
- **Shares**: SMB and NFS; enable/disable, edit basic settings, create, delete.
- **Apps**: state, version, upgrades; start, stop, upgrade (shows what an upgrade changes first); since 0.14.0 (2026-12-06; checked against file03 with reads only, no real app was changed): restart, update images, roll back to a version TrueNAS lists, delete a stopped app, and a "Storage" list of what each app mounts (see "App control limits"). Installing from the TrueNAS catalog (0.15.0, see "Catalog install limits"): Apps > "Install an app…".
- **Snapshots**: periodic tasks, datasets no enabled task covers, one dataset's snapshots with size and expiry;
  create and delete snapshots, roll a dataset back to its newest snapshot (see "Snapshot rollback limits"), and clone
  a snapshot to a new dataset (see "Snapshot clone limits"). (It also stands in for replication status: file03 has no
  replication, cloud sync or rsync tasks. A replication section waits until a replication task exists.)
- **Files** (admins only): Explorer-style browser with real file operations over NFS, folder/selection zip
  download, preview pane (Alt+P), permissions and owner and access control lists (see "Files page").
- **Audit** (admins only): durable audit log.
- **Users** (admins only): local, directory and system accounts and groups with what each can do (admin roles, sudo,
  SMB, shell, SSH password, 2FA, locked, password age) and notes on what deserves a look. Create, edit (name, SMB,
  locked, groups, password) and delete **sharing accounts only**, and create, edit (SMB, members) and delete **sharing
  groups** (see "User administration limits"). Verified on file03 (2026-12-05, `remora-writer` has
  `ACCOUNT_WRITE`): a no-password throwaway user created, edited (name, locked, group) and deleted with its group, all audited,
  nothing left behind. **Not exercised live:** setting a password and SMB access (no password is typed in tests).
- **Sign-in**: Entra ID (OIDC) built into Remora; one Entra group may make changes, everyone else is read-only.
- **Network** (read-only, all signed-in users; released in 0.23.0, deployed 2026-12-07): interfaces (link, negotiated speed, configured addresses with prefix, VLAN parent and tag, MTU; link-local IPv6 and MAC addresses are not shown), host name, domain, gateways, name servers, search domains, and every TrueNAS certificate with its name, kind, common name, key, validity and time left (default `truenas_default` on file03 ends 2027-01-30, 55 days at the time). Notes: a port with an address but no link (red), a certificate ending within 30 days (amber, red inside 7) or ended. Code: `lib/network.ts`, `server/network.ts`, `hub.network()` (+ `networkCached`), `routes/(app)/network`. New read methods `interface.query` (selected fields, `state.link_state`, `state.active_media_subtype`, `state.mtu` by sub-key so the MAC is never read), `network.configuration.config` (takes no parameters: it returns `httpproxy`, which can hold a password, to the server, but `toSettings` passes on only host, domain, gateways, name servers and search domains, and a test checks that) and `certificate.query` (`CERTIFICATE_FIELDS`: **never** `certificate`, `privatekey`, `chain_list`, the signing request). `system.general.config` masks `ui_certificate`, so Remora cannot tell which certificate the TrueNAS UI uses. Checked live against file03.
- **Notifications** (admins only; released in 0.22.0, deployed 2026-12-07; **extended in 0.23.0:** more event kinds and the weekly summary, below): Remora emails admins through an SMTP server (user's choice of channel: email; settings kept on the page, in a file on the volume). Page `/notifications`; settings, SMTP password and what has been reported are in **`REMORA_NOTIFY_FILE`** (cluster: `/data/notify.json`, mode 0600; `REMORA_NOTIFY_FILE=/data/notify.json` is in `deployment.yaml` (k8s 8039cfe); unset = the page says notifications are not set up). The password is **write-only** (set or removed on the page, never sent back, never in the audit log: the audit target says "password changed"); it sits in that file next to the settings, which is as protected as the cluster's other volumes. Code: `lib/notify.ts` (settings, validation, event kinds, `Condition`), `server/notify-store.ts` (file, audited `remora.settings` changes, `requested` first), `server/notify-mail.ts` (`nodemailer`, 15 s timeouts, STARTTLS/SSL/none, scrubs the password from errors), `server/notifier.ts` (`conditionsOf`, `Notifier`, `compose`), `getNotify()` in `instance.ts`, `GET/POST /api/notifications`, `POST /api/notifications/test` (audited `remora.notify`), `hub.serviceRows()`. **Added in 0.24.0: two more kinds, Disks and Dataset quotas** (`lib/watch.ts` rules and types, `server/quotas.ts` shaping, `hub.diskFacts()` / `hub.quotaRows()`, both cached 5 min, new `quotaDatasetsQuery`; no new TrueNAS method, no write). *Disks:* a disk hot (hard disk amber from 50 °C, red from 55; SSD 65/70; a missing or 0 reading is ignored) and ZFS read/write/checksum error counts on a disk (amber), from the same read as the ZFS page (`diskFacts` is null if any part of that read failed, so an unreadable disk list is never taken as "fine"). *Quotas:* per dataset `quota` (against `used`) and `refquota` (against `referenced`), amber/red at the dataset's own `quota_warning`/`quota_critical` (or `refquota_*`) levels from its user properties, inherited or local, default 80/95 as in TrueNAS, 0 = that level off. **Hysteresis:** a condition already reported only ends once the disk is 3 °C (quota: 2 points) below its line, and that margin applies only to the level already reported (a first version applied it to red too and escalated amber to red; the test caught it): `conditionsOf` takes the reported levels (`Held`, from `store.active`). Both are on the weekly summary's "needs a look" list. Old settings files count both kinds as OFF until ticked. **Verified 2026-12-07** on the dev server against file03: 8 pool disks (26-34 °C, no errors) and 12 quota rows (highest 76%: veeam and iso_files), nothing over a threshold, baseline only `space:vault`; thresholds and mails are covered by unit tests, no real mail was provoked. **Added in 0.23.0:** five more kinds, each switched on by the user: **Pool forecast** (a pool forecast to fill within 60 days amber, 14 days red, from `hub.forecasts()` which uses the recorded history only, so it starts on ~9 Dec), **Network link** (a port with an address and no link), **Certificates** (TrueNAS certificates within 30 days, red within 7; the Entra client secret within 45 days, red within 14), **App updates** (`upgrade_available`), **Snapshot tasks** (a task in state ERROR); and the **weekly summary** (`server/summary.ts`, `Hub.summary()`: per pool how full, usable space left, 7 and 30 day change and the forecast; what needs a look; TrueNAS and app updates; NFS client count; `lastSlot` in `lib/notify.ts` finds the Monday 08:00 (day, hour and IANA time zone are settings; default Monday 08:00 Europe/Copenhagen), `lastWeekly` in the file stops a repeat after a restart, switching it on counts from now so a slot that just passed is not sent late, failed sends retry after 10 minutes, a "Send the summary now" button, audited `remora.notify`). A settings file written before a kind existed counts that kind as OFF (`parseConfig(raw, false)`), so nothing starts reporting by itself; ticking a new kind records what is already wrong without mailing it. **Verified 2026-12-07** on the dev server against file03: all nine kinds listed, saved, baseline recorded only `space:vault`, the weekly summary sent through a local SMTP sink with the real pool figures. **What it reports** (each kind can be switched off): pool space at 80%/90% (same figures as the banner, with usable space left), a pool that is not ONLINE or not healthy, TrueNAS alerts at or above a chosen level (WARNING default; not dismissed ones), and a service stopped while enabled shares need it (a stop done from Remora is not reported: `expectStopped`). **Rules:** checked every minute; a condition must be there on 2 checks in a row before it is mailed and gone on 2 before "resolved" is; mailed once, again if a pool gets worse (amber to red), then resolved (optional); **switching on, or adding a kind, records what is already wrong without mailing it** (so vault at 96% is not mailed when first enabled); what has been reported survives restarts; nothing is concluded while TrueNAS is unreachable; a failed send is retried after 10 minutes and nothing counts as reported until a send worked. Read-only toward TrueNAS (no new method; `service.query` through `hub.serviceRows()`). **Verified 2026-12-07** on the dev server against file03 with a local SMTP sink: a test message, then the real vault-full condition mailed after two checks (data from the live hub), and no message when it was already recorded. **A real mail server works** (the user's test message arrived, 2026-12-07); a real problem mail on the live site is still unseen.
- **Warnings** (banners on every page, or admin-only where stated): pool capacity (80% amber, 90% red; `vault` is
  at 96%), TrueNAS certificate expiry (30 days before), Entra client secret expiry (45 days before; admins only).

Open items (none started):

- `DOCKERHUB_TOKEN` is set and CI publishes releases. 0.8.0 was the first run of the fixed tagging: the image is
  `kreove/remora:0.8.0` (digest `sha256:c0e962d2…`), as intended.
- Licensed MIT (`LICENSE`, copyright line "kreove": the user wants their GitHub name, not their own, on it; chosen 2026-12-07).
- `vault` is ~96% full (2026-12-05: 61.2 of 63.7 TiB). Snapshots are not the cause (under 10 GiB there); it is live data. The user deleted
  the `minivault/nvr_frigate` snapshots, which were on `minivault`, so that freed nothing on `vault`.
- A replication section (waits for a replication task).
- Not exercised: a real expired Entra secret, recursive permission apply on a large real folder, video playback,
  desktop drag-and-drop uploads, file03 being down while an NFS mount hangs.

## Safety rules (phase 2)

- **No write without sign-in.** If OIDC is not configured, the writer refuses every write (`writer.ts`).
  Writes need a signed-in member of the admin group and a same-origin POST.
- **Two keys, two connections.** Reads use the read-only key (`TRUENAS_API_KEY`, user `remora-reader`, privilege
  `Remora reads` = READONLY_ADMIN). Until 2026-12-04 that key was by mistake a `truenas_admin` (FULL_ADMIN) key; check
  any new key with `auth.me` before using it. Writes use a separate key (`TRUENAS_WRITE_API_KEY`, user
  `remora-writer`, group `remora-writers`, privilege `Remora writes`) with only these roles: `SHARING_SMB_WRITE`,
  `SHARING_NFS_WRITE`, `APPS_WRITE` (TrueNAS adds `CATALOG_WRITE` with it), `SNAPSHOT_WRITE` + `SNAPSHOT_DELETE`,
  `DATASET_WRITE` + `DATASET_DELETE`, `FILESYSTEM_ATTRS_WRITE`, and, since 2026-12-05, `ACCOUNT_WRITE` (not there when 0.9.0 shipped). Several roles allow more in TrueNAS than Remora
  lists, so the allowlist is what holds the line: `SNAPSHOT_WRITE` also allows rename, hold and
  release (not listed; rollback and clone are, see their limits below); `DATASET_WRITE` also allows rename, set_quota, change_key, promote, lock/unlock and more (only
  `pool.dataset.create`, `update`, `delete` are listed); `FILESYSTEM_ATTRS_WRITE` also allows setacl, acltemplate
  changes and set_zfs_attributes (only `setacl` is listed, see the ACL editor limits below; templates and ZFS attributes are not; `stripacl` and `traverse` are never sent). Never root, never a full
  admin. The user adds roles themselves. **A write connection that logged in before a role was added gets
  `[EACCES] Not authorized` until it reconnects** (restart the dev server or the pod).
- **Named write methods only.** `src/lib/server/truenas/allowlist.ts` lists every write method by name. Add one
  only together with the feature that needs it, after checking its effect on the pinned API version. Anything
  outside shares, apps, snapshot create/delete/rollback/clone, dataset create/update/delete and file permission/owner/ACL
  (pools, rename, promote, encryption, users, system settings) needs the user's OK first. If a state-changing call seems
  needed outside these rules, stop and ask.
- **Every write is audited** (`audit.ts`): who, what, which object, outcome. Never log call parameters. (One
  deliberate exception: a permission change records the new mode and owner in the target, because who set what is
  the point of that entry and neither is a secret.) The writer records `requested` before each call and refuses the
  change if that entry can't be written to `REMORA_AUDIT_FILE`; keep it that way. TrueNAS also keeps its own record
  of `remora-writer`'s calls for 7 days.
- **File changes are audited the same way** (`FileOps`: `requested` first, refused if the audit log can't be
  written, then `ok`/`failed`; names only, never contents). Nothing is overwritten, folders holding another mounted
  dataset are never deleted or moved, symlinks are never followed, pools and the root are never changed, only
  images/pdf/text/audio/video are ever shown inline. Never relax these without asking.
- **Testing against file03:** create and change things only inside the dataset `minivault/remora-scratch`
  (created by the user) and shares on it. Never touch other shares. Testing the Files page needs a mount of
  `minivault/remora-scratch` only. **Apps have no scratch equivalent:** develop against fixtures and the fake
  server, and ask the user before every start, stop or upgrade of a real app. Bulk probes against real datasets
  (even refusals) get blocked; cover refusals with unit tests.
- **Snapshot rollback limits** (user's OK 2026-12-05): `pool.snapshot.rollback` is sent with the snapshot name and
  **no options** (no `recursive`, `recursive_clones`, `recursive_rollback` or `force`), so TrueNAS also refuses
  anything that would destroy a newer snapshot, a bookmark or a clone. Remora adds: only the newest snapshot of a
  freshly read list (older ones: "delete the newer ones first"), never a pool, never a system dataset (`.system`,
  `ix-*`), only an unlocked filesystem, and the caller must type the dataset's name (`confirm`, checked on the server
  too). The dialog lists what uses the dataset (`pool.dataset.attachments`). Code: `snapshot-writes.ts`,
  `POST /api/snapshots/rollback`, `routes/(app)/snapshots`. Test it only on scratch: snapshot, change something in
  scratch on file03 (the live site's Files page), roll back, check it is gone, delete the snapshots. Rollback of
  scratch took under a second; the NFS export kept working.
- **User administration limits** (user's OK 2026-12-05: create, edit, delete users): `user.create`, `user.update`,
  `user.delete` only. `ACCOUNT_WRITE` also allows group.*, privilege.*, any user's password, sudo, shell, SSH keys and API
  keys, so a mistake here could hand out control of the box: the line is `user-writes.ts` + `userManageBlocked` /
  `groupAssignBlockedIn` (`lib/accounts.ts`). **Remora only manages sharing accounts:** local, not builtin/immutable, no roles
  (through any group), no sudo, no login shell, no SSH password. New users get `/usr/sbin/nologin`, `/var/empty`, no home;
  never sent: sudo, sshpubkey, ssh_password_enabled, email, userns_idmap, random_password, shell/home changes, a primary-group
  change, group.* or privilege.*. Only full name, SMB, locked, additional groups and password change; a user may be put only in
  local, non-builtin groups with no roles/sudo that are not the primary group of an account Remora doesn't manage
  (existing memberships stay). SMB needs a password. UID from 1000 up or automatic. Delete: typed username, refused with
  API keys, optional removal of the user's *own* group (named like the user) only. Every check runs on a freshly read
  list (`Blocked` = 409). **Passwords:** from the form only, sent once, never logged, audited, stored or returned; `Writer.run`
  takes `redact` and scrubs them from error text before the audit log and the browser. The audit target names fields
  ("password"), not values. Test with `password_disabled` (no-password) accounts so no password is typed in a test; never
  touch the existing accounts. Code: `user-writes.ts`, `/api/users/{create,update,delete}`, `routes/(app)/users`.
- **Group administration limits** (user's OK 2026-12-05, "users page followup"): `group.create`, `group.update`, `group.delete`,
  `group-writes.ts`, `/api/groups/{create,update,delete}`. A group is managed only if `groupManageBlocked` allows: local, not
  builtin/immutable, no roles, no sudo, not the primary group of an account Remora doesn't manage. Never sent: sudo commands,
  roles/privileges (`privilege.*` stays unlisted), `userns_idmap`, a rename, `delete_users` (always false). Only the SMB flag and
  the members change; members are local sharing accounts, and members Remora doesn't manage (an administrator in the group)
  are kept in the list it sends. Delete: typed name, refused for any user's primary group. GID from 1000 up or automatic.
  Test only with a throwaway group and a no-password throwaway user, never an existing group. Verified on file03 2026-12-05: a throwaway group created, given SMB and a member through the UI, deleted (its user's own group was refused), then its user deleted with its own group; all audited, nothing left (6 users, 8 groups).
- **Snapshot task limits** (user's OK 2026-12-06: create and edit periodic snapshot tasks; `remora-writer` has the role `SNAPSHOT_TASK_WRITE`; **verified on file03 2026-12-06** with a throwaway task on scratch: created and edited through the form, all audited, the test snapshots deleted; the throwaway task (id 12) was left for the user to delete until delete was added, and was then deleted through Remora, see below): `pool.snapshottask.create`, `update` and, since 0.22.0 (user's OK 2026-12-07), `delete` (run stays unlisted even though the role would allow it). **Delete** is sent as `[id, {fixate_removal_date}]` and nothing else; the default `true` lets the snapshots the task made keep their removal dates (still cleaned up when they expire), unticking it leaves them until someone deletes them by hand; either way **deleting a task removes no snapshot**. The caller types the task's dataset (checked on the server on a freshly read list), system datasets are refused, and `pool.snapshottask.delete_will_change_retention_for` (read) tells the dialog how many snapshots came from the task. Code: `planDeleteTask` / `deleteTask` in `snapshot-task-writes.ts`, `POST /api/snapshots/tasks/delete` (+ `/preview`), `lib/components/TaskDelete.svelte`. **Verified live 2026-12-07** on throwaway task 12 (scratch, switched off): preview, typed confirmation, `requested` and `ok` audited, gone from TrueNAS. Edits:
  the preview `pool.snapshottask.update_will_change_retention_for` is on the read allowlist. Code: `snapshot-task-writes.ts`, `lib/components/TaskEditor.svelte`,
  `POST /api/snapshots/tasks` (+ `/update`, `/preview`), `lib/snapshots.ts` (schedule presets and checks). Only ordinary filesystems, never system datasets; a task's
  dataset is never changed; only the fields that differ are sent. **What an edit can delete (measured 2026-12-06 on the real task with read-only calls):**
  TrueNAS's "will change retention" answer is `{dataset: [snapshot names]}` and is non-empty only when the task would **stop owning** snapshots (a new naming
  schema, "datasets below" turned off): with `fixate_removal_date` (Remora's default) they keep their removal dates and are still cleaned up, without it they
  stay until deleted by hand, so unticking that needs `acceptRetentionChange`. A **shorter lifetime** is not in that answer at all (it returned nothing for 1 hour, 1 day or 1
  year) but can remove existing snapshots at the next run, so it needs `acceptShortening`, checked on the server. **Measured with a task-made snapshot on the throwaway task:** shortening 1 week to 2 days with `fixate_removal_date` true still **recalculated** the snapshot's removal to 2 days (source stayed `periodic_snapshot_task`), so fixate does NOT protect against a shorter lifetime: only `acceptShortening` does. A naming-schema change with fixate true turned the snapshot's retention into `source: property` with its removal date kept (still cleaned up). **TrueNAS reports retention only for snapshots the task itself created**: hand-made snapshots with a matching name and the same dataset got `retention: null`, and an empty "will change" preview, whether or not the task was enabled. A task with "take a snapshot even when nothing changed" off creates and then discards the snapshot when nothing changed (state FINISHED, no snapshot). Test only on `minivault/remora-scratch`, and wait for the task to run (set its schedule a few minutes ahead) to get a real task-made snapshot.
- **Snapshot clone limits** (user's OK 2026-12-05): `pool.snapshot.clone` is sent as `{snapshot, dataset_dst}` and
  nothing else (no `dataset_properties`: the clone takes the snapshot's; never promoted, which is not listed). Any
  snapshot of a freshly read list may be cloned. Source and parent must be ordinary, unlocked, **unencrypted**
  filesystems (`edit_blocked`), not system datasets, in the **same pool**; the new name is one component
  (`parent/name`) that must not exist yet (checked first). A clone keeps its snapshot alive: TrueNAS refuses to delete
  the snapshot (and rollback of the origin, which sends no `recursive_clones`) until the clone is deleted, which the
  dataset editor can do (empty = no children, snapshots or users). A clone is not shared and not on the Files page.
  The Snapshots page marks a snapshot that has clones (badge with their names, `clones` property), disables its
  "Roll back…" and the delete button while one is picked; the dataset editor says "Clone of dataset@snap" (`origin`).
  Code: `snapshot-writes.ts` (`parseCloneInput`, `cloneBlocked`, `cloneSnapshot`), `POST /api/snapshots/clone`,
  "Clone…" on each snapshot row. Test it only on scratch: clone a scratch snapshot to a child of scratch, delete the
  clone (dataset editor), then the snapshot.
- **Scrub limits** (user's OK 2026-12-07, after being told the role is broad; **needs `POOL_WRITE` on `remora-writer`, added by the user 2026-12-07**; a write connection that logged in earlier needs a reconnect/pod restart): `pool.scrub.scrub` only, sent as `[pool name, "START" | "STOP"]`.
  TrueNAS accepts no narrower role for any scrub start/stop method (`pool.scrub`, `pool.scrub.scrub`, `pool.scrub.run`), and `POOL_WRITE` also allows creating, exporting and destroying pools and replacing,
  removing or detaching disks (`pool.export`, `pool.create`, `pool.update`, `pool.replace`, `pool.remove`, `pool.detach`, `pool.attach`, `pool.offline`, `pool.expand`, `boot.scrub`: none listed,
  a test asserts it), so **the allowlist is the only line**. PAUSE is never sent. Rules (`scrub-writes.ts`, on a pool read fresh by `hub.scrubTarget`): a start only on an ONLINE or DEGRADED pool that is not
  scanning; a stop only while a *scrub* runs (never a resilver). `POST /api/zfs/scrub` (admins), Start/Stop buttons with a confirmation on the ZFS page, which refreshes every 30 s while a scan runs. The call is a
  job that lasts as long as the scrub; the writer audits `requested`, then `started`, then the job's outcome. **Verified live 2026-12-07** (role `POOL_WRITE` added by the user, dev server on file03): a scrub started and stopped on `minivault` through the page, all six audit entries present (`requested`, `started` and `ok` for each job); the pool's last-scan line then reads "canceled" (the earlier finished scrub of 2026-11-29 is unaffected). TrueNAS reports an absurd time left at 0% ("96694131d") and a full `bytes_processed` for a canceled scan: the page hides both. Never test on `vault` (61 TiB, days of disk load on the pool that is 96% full) without asking.
- **Scrub schedule limits** (user's OK 2026-12-07; released in 0.24.0): `pool.scrub.create` and `pool.scrub.update` only (`delete` and `run` stay unlisted; switching a schedule off replaces delete). Role `POOL_WRITE`, already on `remora-writer` for start/stop scrub; TrueNAS also has the narrower `POOL_SCRUB_WRITE` for exactly create/update/delete, which would be the better key if scrub start/stop were not wanted. Sent as `[{pool: <id>, threshold, description, schedule: {minute,hour,dom,month,dow}, enabled}]` (create) or `[<schedule id>, {only the fields that differ}]` (update); the schedule has no begin/end window. `POST /api/zfs/scrub-schedule` (admins) reads the pool fresh (`hub.scrubScheduleState`: `pool.query` id/name/status + `pool.scrub.query`) and decides create vs update itself: a pool with one schedule is edited, never given a second, a pool with two is refused ("change them in TrueNAS"), create needs a schedule (defaults: threshold 35 days, empty description, on). Validation: cron fields as for snapshot tasks (`scrubCronProblem`), threshold a whole number of days 1-365, description up to 200 characters without control characters. The audit target names fields (`scrub schedule of minivault (schedule, on or off)`), never the description. A schedule that fires often is harmless because the threshold (days since the last scrub) still has to pass. Code: `server/scrub-schedule-writes.ts`, `routes/api/zfs/scrub-schedule`, `lib/components/ScrubScheduleEditor.svelte` (opened from "Change…"/"Schedule scrubs…" next to the schedule on the ZFS page), `lib/zfs.ts` (`ZfsScrubSchedule` now carries `id`, `description`, `cron`). **Verified live 2026-12-07** (dev server, `remora-writer`'s `POOL_WRITE`): on `minivault` (schedule id 5: Sundays 00:00, 35 days, on) the form's full body with only the description changed sent just `{description}`, TrueNAS then showed that change and nothing else (`vault`'s schedule untouched, the stored "00" kept), the description was cleared the same way and TrueNAS read back as before, and repeating a save with nothing changed answered 400 "Nothing to change." Both audited (`requested`, `ok`; target `scrub schedule of minivault (description)`). The form itself (validation, phone width) was checked in the browser. Creating a schedule for a pool with none was not exercised live (both pools have one); it is covered by the fake-server tests.
- **Service control limits** (user's OK 2026-12-07; **released in 0.21.0; tested with the fake server, then exercised live by the user 2026-12-07: start, stop and restart on both SMB and NFS**): `service.start`, `service.stop`, `service.restart` only, only for `cifs` (SMB) and `nfs`, sent as
  `[service, {silent: false}]` (so a failure is an error and is audited as one). The key's existing `SHARING_SMB_WRITE` and `SHARING_NFS_WRITE` allow these methods for *any* service (TrueNAS gates by method), so `service-writes.ts`
  and the allowlist are the line: never `service.update` (the boot setting), reload or `service.control`, never SSH or any other service (stopping SSH could lock the admin out). The state is read fresh first: start only a
  stopped service, stop or restart only a running one, and stop/restart need the service's name typed again (checked on the server). `POST /api/system/service`, buttons on the System page. Restarting NFS pauses every NFS client,
  the cluster nodes and Remora's own Files mounts included, for up to about 90 s (the NFSv4 grace period): the dialog says so and shows the client count. The user has since tested all three actions live on both services (2026-12-07); still ask before running one yourself: SMB is the gentler test
  (stop then start), NFS carries the cluster's storage.
- **Dataset editor limits:** filesystems only; create one filesystem under a parent (no encryption); delete only an
  empty one (no children, no snapshots, nothing from `pool.dataset.attachments`), never recursive or forced, never
  a pool. `.system` and `ix-*` datasets are refused. TrueNAS refuses a quota or refquota under 1 GiB (Remora checks
  first); a child shows its parent's comment (comments inherit). Sizes are an amount plus a GiB/TiB dropdown (`splitSize`/`joinSize`; a size
  that was not touched is not sent back). **Quota alert levels** (`quota_warning`, `quota_critical`, `refquota_warning`, `refquota_critical`, whole
  percent 0-100 or `INHERIT`; empty field = inherit, warning must be below critical) are user properties of the dataset: read from `user_properties`
  (`LOCAL` = its own number, `INHERITED` = `effective_alerts`), sent through the existing `pool.dataset.update`/`create` (no new method). Verified on
  file03 2026-12-06 on scratch (set 70/90, cleared again, audited as field names only).
- **ACL editor limits** (user's OK 2026-12-05: both types, every permission bit): `file-acl.ts`, `lib/acl.ts`, `GET/POST /api/files/acl`, `AclEditor.svelte`. The ACL type is never converted (what is sent must match what TrueNAS reports for that path), owner and group are never sent, `stripacl`/`traverse` never, `canonicalize: false` so the arranged order is kept; max 100 entries; a file has no default entries or inheritance flags; recursion only for folders, behind a confirmation, and a POSIX ACL needs default entries for it (TrueNAS: "Default ACL entries are required in order to apply ACL recursively"). Read with `filesystem.getacl` `[path, false, true]` (every bit explicit, ids resolved to names); a named user/group goes by id when known, else by name (names may have spaces, e.g. `ADdomain users`). One deliberate exception to "never log call parameters", like the permission editor: the audit target lists the entries in one line (who, allow/deny, level or rwx; cut at 420 chars). The name field is a text input with a `<datalist>` of users or groups (`GET /api/accounts/names`, admins, names and a hint only, from `aclNames()`); a typed name or id still works, and TrueNAS still looks it up.
- **Permission editor limits:** only the nine rwx bits (never setuid/setgid/sticky); never an item with an ACL, a
  symlink, a pool folder or a system dataset; recursion stays inside the one dataset (`traverse` never set) and
  needs a confirmation. Plain `chown` when only owner/group change (the jobs run through TrueNAS).
- **App control limits** (user's OK 2026-12-06: restart, refresh images, roll back, delete, show mounts; key role `APPS_WRITE`, which also allows `app.create`, `app.update` (the config), `convert_to_custom`, `registry.*` and `image.*`: none of those are listed). Methods: `app.redeploy`, `app.pull_images` (always `{redeploy: true}`), `app.rollback`, `app.delete`, all jobs; `app.rollback_versions` is on the read list. Code: `server/apps.ts`, `appAction` in `write-routes.ts`, `/api/apps/[name]/{restart,update-images,rollback,rollback-versions,delete}`, `routes/(app)/apps`. Rules: restart for a running or crashed app, image refresh for a running one; rollback only to a version `app.rollback_versions` lists *at that moment* (chart versions), never the current one, never a custom app, only in a settled state, with `rollback_snapshot` chosen by the caller; delete only a **stopped, non-custom** app with its name typed again (checked on the server), sends only `remove_images` and `remove_ix_volumes` (both default off) and **never** `force_remove_custom_app` or `force_remove_ix_volumes` (so TrueNAS may refuse to remove volumes that hold data). A delete never touches the host paths an app mounted. No `values`/config is ever sent or read. **Not exercised against a real app:** apps have no scratch equivalent, so ask the user before the first live restart/rollback/delete; the fake-server tests cover the exact calls.
- **Catalog install limits** (user's OK 2026-12-06: a form built from the app's own schema; guardrails: host paths only inside pools, risks need a tick; `app.create` under `APPS_WRITE`). Read: `app.available` (list of 566 apps: 16 stable, 550 community, cached 10 min in the hub) and `catalog.get_app_details` (newest version's schema, risks, run-as, capabilities). Write: `app.create` only, sent as `{app_name, catalog_app, train, version, values}` and **never** `custom_app` or a compose file; always the newest version TrueNAS lists. Code: `lib/app-schema.ts` (schema model, defaults, show_if, validation, pruning; shared by the form and the server), `lib/catalog.ts`, `server/catalog.ts` (shaping), `server/catalog-writes.ts` (the rules), `server/catalog-routes.ts`, `/api/catalog`, `/api/catalog/[train]/[name]`, `/api/apps/install` (+ `/preview`, which changes nothing), `lib/components/SchemaField.svelte`, `routes/(app)/apps/install`. Rules: values are pruned to the fields the form shows (hidden-by-`show_if` fields are not sent; `hidden: true` fields keep their default) and re-validated on the server against a fresh schema; every host path must be an existing folder under `/mnt/<pool>/…` (never a whole pool, `..`, hidden/`ix-*` system folders), shown with its dataset before installing; **`host_path_config.acl_enable` is refused** (an install must never change a folder's ACL; use the Files page); apps with catalog risks or run-as root need `acceptRisks`; passwords (private fields) are sent once, scrubbed from errors (`Writer.run` redact) and the audit target names the fields, not values. Checked on 56 real schemas (all 16 stable + 40 community): all handled by the form (types string, text, int, boolean, hostpath, path, ipaddr, uri, dict, list; refs timezone, node_bind_ip, certificate, gpu_configuration, normalize/*; their choices are inlined in `enum`), 24 install with defaults, the rest need required values (passwords etc.). An unknown type/ref/sub-question/operator makes `unsupportedReason` refuse that app (TrueNAS UI instead). Host paths given to an app are **not** limited by the writable list (the app runs as its own user). **Not exercised against a real install:** preview and the guards were run live (read-only); no app has been installed. Ask before the first live install.
- **App mounts (read-only):** `lib/app-mounts.ts` reads `active_workloads.container_details[].volume_mounts` from `app.query` (no config). `mode` is usually empty, so rw/ro is not shown. `/mnt/.ix-apps/*` and Docker volumes are "internal". The dataset editor lists apps whose host mounts cover or sit inside the dataset (`DatasetDetail.app_holds`) because **a running container that bind-mounts a pool keeps its own copy of every dataset mounted when it started: that kept `minivault/vergeos/datastore2` "busy" (`EBUSY`, `mounted: NO` on the host) until the app (next-explorer, since removed from use) was stopped, 2026-12-06.** An app with no containers (stopped) shows no mounts.
- **Apps:** upgrades go to the exact summary version and never send `values`; `config`/`notes` are never fetched,
  job results never leave the server.

## Users page

`user.query` and `group.query` on the read key (`ACCOUNT_READ` is in READONLY_ADMIN), admins only (`routes/(app)/users`,
`hub.accounts()`, `lib/server/accounts.ts`, `lib/accounts.ts`). Read fresh on each load, no cache. **Never select**
`unixhash`, `smbhash`, `password_history` (hashes) or `sshpubkey`: `USER_FIELDS` is the list and a test checks no hash
can come out. `group.query` fails with a bare `'name'` error when `order_by` is `name`, so both lists are sorted in code. A user lists
group **ids** (`groups`) and a group lists user **ids** (`users`, local members only); the primary group is an object
with `bsdgrp_group`. file03 has 158 users (6 local non-system, 97 from the directory, 55 system) and 203 groups.
Account writes: see "User administration limits" in the safety rules.

## Files page

The TrueNAS API has `filesystem.listdir/stat/mkdir/setperm/chown` but no delete, rename, move or copy, and
`filesystem.get/put` need FULL_ADMIN, so Remora works on `REMORA_FILES_ROOT`, a folder of NFS mounts mirroring
`/mnt` (`src/lib/server/files.ts`, `file-ops.ts`, `file-routes.ts`, `file-http.ts`, `zip.ts`,
`file-permissions.ts`; `/api/files/*`; `routes/(app)/files`; components in `lib/components/files/`).

- **Mounts in the cluster (since k8s commit 31625c1, 2026-12-05):** in-tree `nfs:` volumes in the Deployment: `/files/vault`
  and `/files/minivault` (the pool roots, `readOnly`) plus one read-write volume for each **writable dataset**, nested in them. **Writable
  datasets: `minivault/remora-scratch`, `minivault/downloads` (k8s commit ecc770a) and `vault/media` (a8da3dc), all 2026-12-05. A
  read-write mount is inherited by the child datasets mirror-mounted below it, so `vault/media`'s five children (`movies`, `shows`,
  `miniseries`, `books`, `music`) are writable too (checked), whether or not they have a volume of their own; to keep a child
  read-only it would need its own `readOnly` volume.** Everything else is read-only,
  enforced by the mount and not only by Remora (user's decision, 2026-12-04; widened 2026-12-05 to "option A": a dataset becomes
  writable only by an explicit read-write volume, one k8s commit each, never by making a pool-root volume read-write). Every other dataset is a **mirror mount**:
  the NFS 4.2 client mounts an exported child dataset by itself the first time it is opened (any `lstat` triggers it, so
  `isMountPoint`'s device check works), read-only like its parent. (`nfs_mountpoint_timeout` is 500 s, but the 36 mounts were all still there ~17 min after a rollout with
  no traffic, so don't count on idle expiry either way; it would remount on access.) So **a new dataset needs only its
  export** (the dataset editor makes it); no volume, no k8s commit, no restart. A dataset with no export, or one that is `mounted: NO` on
  file03, shows as an empty folder (the Files page says so, `folderNotice`). Before 31625c1 there were 36 volumes, one per dataset;
  a pod whose NFS volume fails to mount does not start, which is why the roots and scratch must stay exported.
- **Exports on file03:** the originals were left alone. Remora created NFS share 37 (scratch, rw) and 38-58
  (read-only exports of the rest), all with hosts = the six cluster node IPs (10.2.110.221-225 and .192) and no
  user mapping. Never maproot root without asking.
- **Identity:** the pod runs as uid/gid 1000, which is `nfs_user:nfs_users` on file03. Some folders are not
  readable by that user (e.g. `vault/object-storage/minio` gives "No permission"). The scratch dataset's owner was
  changed to nfs_user by the user (Remora cannot do that without the permission role).
- **Making a dataset visible:** the dataset editor has a "Files page" section (`GET /api/datasets/files-access`: mounted
  = the folder is its own filesystem in the pod, `FileStore.isMountPoint`; export = an NFS share for exactly its path).
  `POST /api/datasets/files-export` creates the export (`files-access.ts`): read-only, `hosts` = `REMORA_FILES_EXPORT_HOSTS`
  (the six node IPs; wildcards refused), no user mapping, one per path, never for system, locked or oddly mounted
  datasets. Only the name is accepted from the browser. Never writable, never `maproot`. Nothing else is needed for the pod to see
  it. A new export can take about a minute to show (the client's directory cache); the editor has "Check again". Verified on a
  throwaway child of scratch (share created, audited, deleted again with the dataset).
- **Mirror mounts, as tested (2026-12-05):** throwaway read-only pods that mounted only `10.2.110.23:/mnt/minivault` and `/mnt/vault` reached
  26 of 28 datasets under minivault (the other two: an unexported clone, an empty folder, and `vergeos/datastore2`, `mounted: NO` on
  file03) and 9 of 9 under vault; crossed mounts inherited `ro` (a write to scratch through the read-only parent gave EROFS). The live
  pod after the change reached 36 of the 37 datasets (only `datastore2`). **To check a rollout:** walk `/files` and compare with
  `pool.dataset.query`, don't count mounts (the count grows as folders are opened: 3 at start).
- **Making a dataset writable (user's decision 2026-12-05, option A):** three things must all be true: (1) an explicit read-write
  `nfs:` volume for it in `deployment.yaml`; (2) an export that allows writes for the nodes: file03's *original* read-write shares do
  (they win over Remora's read-only host exports), Remora's own exports are read-only and stay that way (never writable, never `maproot`;
  a rw export for a dataset with no original one is made in TrueNAS or needs the user's OK); (3) a folder uid 1000 (`nfs_user`) can
  write to (pool roots, `container-data`, `virtualization`, `vsphere` and minio are root-owned or 568-owned; Remora's permission and ACL
  editors can change that). **Measured 2026-12-05** with a throwaway pod that mounted both roots read-write and made `access(W_OK)`
  checks, no writes: already writable on the server for the nodes are `backups`, `backups/kubernetes`, `container-data/{archived-data,
  arr-stack-data,kubernetes-data}`, `downloads` and `vault/media` with its five children; read-only on the server for the nodes
  (only Remora's ro export reaches them): `nvr_frigate`, `iso_files`, `docker-data`, `xen/{datastore1,iso_files}`, `backups/{morpheus,
  vcenter,veeam}`. Pool-root volumes read-write (option B) would make every dataset in the first group writable at once: don't.
  There is no trash: a delete in a writable dataset is final, so a snapshot first (Remora can take one) is the cheap safety net.
- **The writable list (built 2026-12-05, user's decision: option 1; step 1 deployed in 0.12.1):** `lib/writable.ts` (rules and `checkWritable`),
  `server/settings.ts` (`SettingsStore`, the JSON file), `FileStore`'s `writePolicy` (checked inside `#assertWritable`, which every
  mkdir/rename/move/copy/remove/upload goes through), `GET/POST /api/files/writable`, the dataset editor's "Writable from the Files page" control.
  A rule is a dataset below a pool plus `children`; with children off a child *dataset* (device boundary, `isMountPoint`) is not covered.
  Rules only ever allow: **the mount still wins** (a read-only mount or export refuses whatever the list says), and what must never be writable
  is pinned by an explicit `readOnly` volume in the Deployment, which no setting can override. Pools and system datasets can't be listed.
  `REMORA_SETTINGS_FILE` turns it on (unset: the mounts alone decide, as before); a settings file that can't be read means nothing is
  writable. `REMORA_FILES_WRITABLE_SEED` fills the list on the first start only. Each change is audited (`remora.settings`, requested first,
  refused if the audit log can't be written). The listing says `writable`/`readOnlyReason` per folder and the Files page disables the write
  actions there. Permission/owner/ACL changes go through TrueNAS and are not limited by the list. **Rollout:** (1) DONE 2026-12-06 (0.12.0, then 0.12.1 which opens the
  settings at start-up): `REMORA_SETTINGS_FILE=/data/settings.json` and the seed `minivault/remora-scratch,minivault/downloads,vault/media*`, mounts
  unchanged, no change in behaviour. (2) DONE 2026-12-06 (k8s commit 53a3dfe): one k8s commit that made the pool roots read-write, adds explicit `readOnly` volumes for the
  pins the user chose on 2026-12-06 (`minivault/backups/kubernetes`, `minivault/object-storage`, `minivault/nvr_frigate`,
  `minivault/backups/veeam`), and dropped the three per-dataset read-write volumes (scratch, downloads, media). **Now the list is the only
  thing between Remora and every dataset the file server already allows for the nodes and uid 1000 can write to**: checked by an access test
  from the pod, those are `backups`, `container-data/{archived-data,arr-stack-data,kubernetes-data}`, `downloads`, scratch and `vault/media` + its five
  children; of them `backups`, `archived-data`, `arr-stack-data` and `kubernetes-data` are not on the list and not pinned (the user chose the pins). Verified live: the pins are `ro` mounts (EROFS), the roots `rw`, 36 of 37 datasets reached, settings file unchanged. The policy itself can only
  be exercised signed in (unit tests and the dev server cover it): check that the Files page shows "Read-only here" on an unlisted dataset such as
  `container-data/kubernetes-data`. To pin another dataset, add a `readOnly` volume for it (a k8s commit); to make one writable, use the dataset editor.
- **Settings:** `REMORA_FILES_MOUNTS_ONLY=true` makes Remora write only inside mounted datasets and never rename,
  move or delete a dataset's own folder; `UV_THREADPOOL_SIZE=32` keeps a stuck mount from starving the server
  (NFS mounts are `hard`); `BODY_SIZE_LIMIT=Infinity` is set in the Dockerfile for uploads.
- **Behaviour:** names that already exist are never overwritten (a copy gets a numbered name); uploads go to a
  temporary name and are hard-linked into place; listing times out after 30 s.
- **Downloads and previews:** zip download uses Remora's own streaming writer (`zip.ts`, no dependency, ZIP64,
  200k-entry cap, `REMORA-NOTES.txt` lists skipped items). `downloadHeaders` in `file-http.ts`: `?inline=1` only
  for safe types, `?preview=1` embeds images (SVG only ever as a picture), audio and video as attachments, PDF is
  served inline without the sandbox CSP (the sandbox stops browsers' PDF viewers), everything else is an opaque
  download. Previews are audited as `files.preview`, deduplicated for 10 minutes.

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
  `filesystem.setperm` and `filesystem.chown` are jobs.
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
  Both bugs hid behind the fixture engine until it was made to behave the same way. ZFS property objects have `value` (display text, which TrueNAS upper-cases for some, e.g. `origin` and `clones` become
  `MINIVAULT/X@Y`), `rawvalue` and `parsed`: read names from `rawvalue`. A dataset's comment is under
  `user_properties.comments` (query with `retrieve_user_props: true`). `pool.dataset.attachments` lists shares, apps
  and so on that use a dataset (read key may call it); `pool.dataset.snapshot_count` is cheap. A name that doesn't
  exist makes those two fail obscurely, so check it with the dataset query first.
- TrueNAS accepts a second NFS share on a path that is already exported.
- `replication.query` returns `encryption_key` and `ssh_credentials`: never select them. There is no
  `core.get_events` on the versioned endpoint, and the read key may not subscribe to `zettarepl.state`.

- **No SMART in the API (25.10, learned 2026-12-07):** the schema has no `smart.*` method at all (`smart.test.results`, `smart.test.disk_choices`, `disk.smart_attributes` all answer "Method does not exist" on file03), so
  Remora cannot show SMART attributes or self-test history. What exists: `disk.query`/`disk.details`/`device.get_info` (model, size, bus, rotation; the last two carry serials: do not use), `disk.temperatures`,
  `disk.temperature_agg`, `disk.temperature_alerts`, reporting graphs; smartd's own warnings arrive as alerts (Alerts page). A "Disks" page would only repeat the ZFS and Monitoring pages.
- **Pool vs usable space (learned 2026-12-07):** `pool.query` size/allocated/free are raw disk space including RAIDZ parity; the root dataset's `used`+`available` is what can be written (`vault`: 48.9 of 50.7 TiB used,
  1.87 TiB left, while the pool says 61.2 of 63.7 TiB and 2.50 TiB free). The overview banner, the Overview tiles and the ZFS page headers show the usable left (`Pool.usable_left`, from `pool.dataset.query` in the hub's `#loadPools`) next to the raw figure.

## Development target

- Primary test box: `file03`, a TrueNAS SCALE file server with pools `vault` and `minivault`.
  It runs TrueNAS **25.10.8**; its newest API version is **v25.10.5** (endpoint `/api/v25.10.5`; the format
  is `vYY.MM.P`, not `vXX.Y`). The code pins the versioned endpoint, never `/api/current`.
- Reads use a **read-only API key** from `TRUENAS_API_KEY`, writes a scoped key from `TRUENAS_WRITE_API_KEY`
  (see the safety rules), with `TRUENAS_HOST` for the host. Keep them in `.env` (gitignored). Never commit a key,
  and never log it.
- file03 has the default self-signed certificate (CN=localhost). It is pinned with `TRUENAS_TLS_FINGERPRINT`
  (`npm run tls:fingerprint`). **That certificate expires 2027-01-30**; after TrueNAS renews it, update the
  fingerprint (in the cluster: `deployment.yaml`). Remora reads the expiry on connect
  (`TrueNASConnection.certificate`) and shows a banner and a sidebar line from 30 days before (`certificate.ts`).
- The dev server's files root (`REMORA_FILES_ROOT=.data/files-root`) is a plain local folder, but permission and ACL changes go to TrueNAS by path: to try them on file03, make the item inside `minivault/remora-scratch` on file03 (live site, Files page) **and** an empty folder of the same name under `.data/files-root/minivault/remora-scratch/`, so the dialog can open it. NFSv4 ACLs only exist on datasets of the SMB type: test them on a throwaway child dataset of scratch (dataset editor, "Used for: SMB shares"), and delete it afterwards. Git Bash rewrites arguments that start with `/mnt`: set `MSYS_NO_PATHCONV=1`.
- The dev server runs on **5174** (the user's switchboard dev server holds 5173). `REMORA_DEV_USER=<name>` in
  `.env` bypasses sign-in on the dev server only. Development needs a machine on the home LAN to reach file03.
  When it can't be reached, build against recorded fixtures (`npm run api:fixtures`, then
  `REMORA_FIXTURES=fixtures/<version>`) instead of guessing response shapes.

## Sign-in (Entra ID)

App registration "Remora": client id `1755b555-c4ba-4d13-92c9-508f0cbd7e29`, tenant
`4e3c0409-c42b-4a76-b3d0-39efc865cc6f`, admin group "Remora Admins" `9fad0600-dd2f-4517-a8c1-fa136155eef3`. Redirect
URIs: `https://remora.doman.dk/auth/callback` and `http://localhost:5173` + `5174/auth/callback`.

The client secret (one, description `remora.doman.dk_2…`) **expires 2028-12-02**. It is given to Remora as
`OIDC_CLIENT_SECRET_EXPIRES` (YYYY-MM-DD, set in `deployment.yaml`); admins see a banner from 45 days before
(first on 2028-10-18; `lib/secret.ts`), and a sign-in that Entra rejects with `invalid_client` / AADSTS7000222 /
7000215 lands on `/auth/error?code=secret` (`server/auth/errors.ts`). **To renew:** new secret in Entra, then
`tools/remora-secrets.sh cluster-management --replace` (k8s repo), then the new date in `deployment.yaml`.

## Decisions

- Frontend: **SvelteKit 3** with `adapter-node`; its server routes are the proxy (one deployable).
  Push to the browser is Server-Sent Events (`/api/live`), fed by one shared TrueNAS connection (`hub.ts`).
- Package manager: **npm**. Test runner: **Vitest**.
- License: MIT, copyright holder "kreove" (user's decision 2026-12-07).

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
- Shell gotchas on this machine: Git Bash's `tar` is GNU tar (use `C:\Windows\System32\tar.exe` to test zips);
  heredocs have dropped backslashes in regexes (use the Edit tool for code containing them); Windows symlink
  tests need junctions (EPERM otherwise).

## Deployment and releasing

- Runs on **`cluster-management`** (Omni), delivered by Argo CD from the GitOps repo **`kreove/k8s`**
  (local checkout `D:\Git projects\k8s`; read its `CLAUDE.md` and `docs/fleet-state.md` first). Manifests:
  `gitops/management-cluster/apps/remora/`, Application `gitops/management-cluster/applications/60-remora.yaml`.
  Changes go through git there, never `kubectl apply`. Argo CD picks a push up within a few minutes (a refresh
  annotation on the Application speeds it up).
- Namespace **`remora`**; exposed through **Traefik Ingress** at `https://remora.doman.dk` (LAN only,
  cert-manager `letsencrypt-prod-cloudflare`). The A record points at Traefik (10.2.110.65) in AD DNS.
- In the cluster Remora reaches file03 at `10.2.110.23` (same address as the NFS volumes). The Secret
  `remora/remora-secrets` holds `truenas-api-key`, `truenas-write-api-key`, `oidc-client-secret` and
  `session-secret` (generated, kept on `--replace`). The user creates and updates it with
  `tools/remora-secrets.sh` in the k8s repo. The OIDC issuer, client id, admin group, files settings and secret
  expiry date are plain env vars in `deployment.yaml`.
- The Deployment mounts the Longhorn volume `remora-data` (1 GiB, `pvc.yaml`, `storageClassName: longhorn` because
  cluster-management has no default StorageClass; the user agreed to this exception to the PVC rule) for
  `/data/audit.jsonl`, and uses `strategy: Recreate`, so each deploy has a few seconds of downtime.
- **Cluster access:** the `claude` Omni service account; its key and env file live outside any repo
  (`~/.config/omni/claude.env`, never echoed). Kubeconfigs from it **expire after 24 hours**; mint a new one with
  `omnictl kubeconfig ~/.kube/omni-claude.yaml --cluster cluster-management --service-account --user claude
  --groups system:masters --ttl 24h --force --force-context-name cluster-management` after sourcing the env file
  (recipe: the k8s repo's `docs/fleet-state.md`). Use `KUBECONFIG=~/.kube/omni-claude.yaml`; there is no default
  kubeconfig. From Git Bash, `kubectl exec` paths need `MSYS_NO_PATHCONV=1`, or `/data/...` becomes
  `C:/Program Files/Git/data/...`.
- **Releasing:** bump the version in `package.json` and `package-lock.json`, commit, push `main` and wait for its run
  to be green, then push **only** the tag `vX.Y.Z` (the push of branch and tag together does not start a tag run).
  `.github/workflows/build.yml` tests (Linux) and builds on every push; on a `vX.Y.Z` tag it checks the tag against
  `package.json`, logs in to Docker Hub with the repository secret `DOCKERHUB_TOKEN` (the user's; never ask for or
  handle the token), refuses to overwrite a published version, publishes
  `docker.io/kreove/remora:<version>` and prints the `image: …@sha256:…` line to pin in the run summary. Then pin
  that line in `deployment.yaml` of the k8s repo (only when the user asks to deploy) and check the rollout:
  `Synced Healthy`, the pod's image digest, `/healthz`, the mounts (3 at start, then one per opened dataset; `grep " /files/" /proc/mounts`,
  only scratch, downloads and `vault/media` (and its children) `rw`; compare what a walk reaches with the datasets, see "Mirror mounts"), and the live site. Image by hand, if CI can't be used (Windows has no Docker; WSL `Ubuntu-24.04` does):
  `git archive vX.Y.Z | wsl -d Ubuntu-24.04 -- docker build -q -t docker.io/kreove/remora:<version> -`, then push
  (the user does `docker login` themselves).

## Release history

Images are `docker.io/kreove/remora:<version>`, pinned by digest in the k8s repo. All released 2026-12-04 unless
noted. Digests are abbreviated.

| Version | What | Image | k8s commit |
|---|---|---|---|
| 0.2.0 | Entra sign-in, share changes, app actions (the write connection with the scoped key) | 26cdf37e | 7094d94 |
| 0.3.0 | Snapshots page (read-only) | | |
| 0.4.0 | Durable audit log, Audit page, `remora-data` volume | | |
| 0.5.0 | Snapshot create and delete | | |
| 0.6.0 | Dataset editor | dae69f62 | 1f4247f, 0b14635 |
| 0.6.1 | Certificate expiry warning | 1f8d820d | c640429 |
| 0.7.0 | Files page, all 36 mounts (0138aaf) | 001af664 | 28e0dfa |
| 0.7.1 | Folder and selection zip download | 20600a9c | 45df2f4 |
| 0.7.2 (12-05) | Preview pane, file permissions and owner | 3ae72139 | f73b2fe |
| 0.7.3 (12-05) | Entra secret expiry warning, CI | 64335b11 | 13e0e36 |
| 0.7.4 (12-05) | Pool capacity warning; first image published by CI (`0bf73759`) | 0bf73759 | bbf66ba |
| 0.8.0 (12-05) | ACL editor (NFSv4 and POSIX) in Files > Properties; CI-published, tagged `0.8.0` | c0e962d2 | 303597b |
| 0.9.0 (12-05) | Snapshot rollback to a dataset's newest snapshot; CI-published | 30af9c5c | 0a34253 |
| 0.10.0 (12-05) | Files-page export from the dataset editor, snapshot clone (badge, origin), Users page with account create/edit/delete; CI-published | af9ea63a | 66acda6 |
| 0.27.3 (12-08) | Server setup: API key names are `<user>-<timestamp>` (TrueNAS wants them unique server-wide); CI-published | aa5ebb6a | f622a8f |
| 0.27.2 (12-08) | Server setup: privilege groups by gid with read-back and rollback (TrueNAS 27.0), preview names where an existing privilege really goes; CI-published | 22b1aebb | cc53b05 |
| 0.27.1 (12-08) | Server setup: retry the API key when TrueNAS does not see the new membership yet, explain a persistent refusal, audit failed setup attempts; CI-published | 0c63c4ee | a3a3502 |
| 0.27.0 (12-07) | Set a new server up from an administrator's login (users, groups, privileges, API keys; login never kept; its own method allowlist; keys removed again on failure); CI-published | 52509ff8 | d801ba6 |
| 0.26.0 (12-07) | Several TrueNAS servers: Servers page (keys write-only, checked before saving), `/s/<id>/…` addresses, header switcher, All servers page, per-server alerts, history and audit stamp; `REMORA_SERVERS_FILE`; CI-published | be50dbf8 | 1898bd8 |
| 0.25.0 (12-07) | Menu: an icon for every page, four collapsible groups (state in the `remora_nav` cookie); CI-published | 586bab8f | e690ae4 |
| 0.24.0 (12-07) | Email alerts for hot disks, disk errors and dataset quotas; create and edit a pool's scrub schedule (ZFS page); README rewrite, MIT licence; CI-published | 1a1f569c | 89b9ba4 |
| 0.23.0 (12-07) | Network page (interfaces, addresses, certificates), five more notification event kinds, weekly summary email; CI-published | ffb119b2 | 32a32ce |
| 0.22.0 (12-07) | Email notifications (Notifications page: SMTP settings, test message, pool space/health, alerts, stopped services), NFS clients table on the System page, delete periodic snapshot tasks, phone-width layout fix; CI-published | 40df0864 | 8039cfe |
| 0.21.0 (12-07) | Start/stop/restart SMB and NFS services on the System page (typed confirmation, state checked fresh); the user then tested start/stop/restart on SMB and NFS live; CI-published | 49c53e32 | f9cabfc |
| 0.20.0 (12-07) | System page (services, update status, NFS clients), usable space left on the Overview and ZFS pool headers; CI-published | e85fca4d | e0fa881 |
| 0.19.0 (12-07) | Start/stop scrub on the ZFS page (`pool.scrub.scrub`, needs `POOL_WRITE`), usable space left in the pool-full banner, banner can be closed per pool; CI-published | fd88743e | 4e7a15f |
| 0.18.0 (12-07) | Space page (usable space used and left, biggest datasets, growth and forecast from Remora's own usage record); CI-published | 21b264ed | ce3c219 |
| 0.17.1 (12-06) | Monitoring charts: crosshair followed the pointer 58 px off, charts overlapped (auto grid column); CI-published | bd8edb6f | 66f1b74 |
| 0.17.0 (12-06) | Monitoring page (history of CPU, memory, ARC, load, network, disk I/O and temperatures); CI-published | 1648e60c | 17a094d |
| 0.16.0 (12-06) | ZFS page (read-only pool status and settings), GiB/TiB size dropdown and quota warning/critical levels in the dataset editor, install job progress; CI-published | 3e2cfa71 | 80f8378 |
| 0.15.0 (12-06) | Install apps from the TrueNAS catalog (form from the app schema, host-path and risk guards); CI-published | 84bf8421 | eb9fb7b |
| 0.14.0 (12-06) | App restart, update images, roll back, delete; app Storage list and app holds in the dataset editor; CI-published | 6e19c9bf | 15ec3a6 |
| 0.13.0 (12-06) | Create and edit periodic snapshot tasks (guarded: a shorter lifetime and a naming change need acceptance); CI-published | fe5696e9 | ed843cf |
| 0.12.2 (12-06) | Datasets page as a collapsible tree; CI-published | 376bd073 | ee0b4e7 |
| 0.12.0/0.12.1 (12-06) | Writable list (settings file, editor control, per-folder read-only state); 0.12.1 opens the settings at start-up; CI-published | 7605a1ce / ebb92e85 | 1902772 / 16ef369; mounts switched in 53a3dfe |
| 0.11.0 (12-05) | Group management on the Users page, user/group picker in the ACL editor, mirror-mounted Files page (3 volumes, export-only), unreachable-dataset hint; CI-published | 7f490db0 | 83b9215 |
