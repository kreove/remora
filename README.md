# Remora

A fast, self-hosted rompanion UI for TrueNAS SCALE. Remora runs next to your NAS (like the
fish it is named after) and shows what you rheck every day on one live screen: pool health
and usage, throughput, ARC, alerts, running jobs and a fast dataset table. It also covers the
chores you do in between, such as snapshots, shares, apps, file permissions and a browser for the
files themselves. Anything rare stays in the official UI.

It talks to the TrueNAS middleware over the versioned JSON-RPC 2.0 WebSocket API through a
small server-side proxy that holds the API keys. The browser never sees a key. Remora is
built for TrueNAS SCALE 27 and pinned to one API version (see below); it does not talk to 25.10 or older.

**Status:** in use daily on one NAS. Everything that only reads works with a read-only key and no
sign-in set up; everything that changes something needs a second key, sign-in and an admin
(see [Making changes](#making-changes)). Background and design: [docs/spec.md](docs/spec.md).

## Features

Pages everyone who signs in can see (read-only):

- **Overview**: pool tiles (usage, usable space left, health, scrub state), network and disk
  throughput, ARC hit rate, alert summary and system info.
- **Datasets**: a collapsible tree like TrueNAS's, loaded once and drawn virtualized, with search. Admins can also make a volume (zvol) for iSCSI, NVMe-oF or a virtual machine, make one larger and delete an unused one, and rename or move a filesystem or promote a clone (Remora refuses while anything uses it).
- **Space**: where each pool's space went, the biggest datasets, 7 and 30 day growth and a
  forecast of when the usable space runs out. TrueNAS keeps no history of this, so Remora records
  its own (`REMORA_SPACE_FILE`).
- **ZFS**: per pool the health, notes worth a look, the vdev tree with each disk's model, size,
  temperature and error counters, pool properties and the root dataset's settings.
- **Monitoring**: history of CPU, memory, ARC, load, network, disk I/O and temperatures.
- **Shares**, **Snapshots** (periodic tasks and what they cover), **Apps**, **Alerts**, **Jobs**.
- **System**: services, update status and the connected NFS and SMB clients (who is signed in over
  SMB is shown to admins only).
- **iSCSI**, **NVMe-oF** and **S3** (TrueNAS 27's own object storage): what is configured, who
  may connect and what stands out.
- **Network**: interfaces, addresses, name servers and certificates with their expiry. Admins can get a Let's Encrypt certificate through a DNS authenticator made in TrueNAS (TrueNAS then renews it by itself) and make it the web interface's certificate; Remora keeps its own connection working through the switch.
- **Ctrl+K / ⌘K** command palette, and banners for a full pool and for certificates that are
  about to expire.

Pages for admins only:

- **Files** (needs `REMORA_FILES_ROOT`): an Explorer-style file browser. Folder tree, address bar,
  details view with sorting, search in the folder, back/forward/up, right-click menus, keyboard
  shortcuts (F2 rename, Del delete, Ctrl+C/X/V, Alt+arrows, F5), drag and drop to move or copy
  (Ctrl copies) and to upload files or whole folders from the desktop, download of files, or of
  folders and selections as a zip, a preview pane, and permissions and access control lists. See
  [The Files page](#the-files-page).
- **Users**: local, directory and system accounts and groups with what each can do. Sharing
  accounts and groups can be managed here.
- **Notifications**: email alerts and a weekly summary. See [Notifications](#notifications).
- **Audit**: the durable log of every change Remora made.

Alerts and jobs are updated from TrueNAS push events (`core.subscribe`), not polling. A job tray
shows progress of running jobs on every page.

Remora is pinned to one API version (`/api/v27.0.0`), with TypeScript types generated from
that version's schema. A TrueNAS upgrade keeps the old endpoint, so nothing breaks
silently. When the box starts offering a newer API version, Remora shows a notice until
you regenerate the types. (API versions only change when the API does, so a new release does not always bring a new
one.) A server must serve that version: TrueNAS 25.10 and older do not, and need Remora 0.34.x.

## Several servers

Remora can watch more than one TrueNAS server. The server in `TRUENAS_HOST` (with `TRUENAS_API_KEY` and `TRUENAS_WRITE_API_KEY`) is the primary and works as before: every address without a server in it is the primary. With `REMORA_SERVERS_FILE` set, admins add others on the **Servers** page (and, if you leave `TRUENAS_HOST` out altogether, the first server added there can be made the main server instead, see below): a name, the host, the server's certificate fingerprint (Remora can read it for you to compare with the one in TrueNAS) and a read-only API key, plus an optional write key if Remora should make changes there. Before saving, Remora logs in with the keys and shows who they are and what they can do, and warns about a read key that can change things.

- **Adding a server:** either paste a read key (and optionally a write key) you made in TrueNAS, or let Remora set itself up: give a TrueNAS administrator's user name and password once, pick which features it may change, and Remora creates its own read-only and write users on that server, with their groups, privileges and API keys, then logs out. The login is used for that one request and is never stored or logged, nothing that already exists on the server is changed, and every step is recorded in the Audit page. TrueNAS 27 and later accept only its four predefined roles in a privilege, so there the write user gets Sharing Admin and/or Replication Admin (never Full Admin): shares, datasets, file permissions, iSCSI, NVMe-oF, S3 and snapshots work, while apps, pool changes, scrub schedules, update installs and user administration stay read-only, and deleting datasets and snapshots does not work.
- **Replacing keys:** on a server that is already added, Edit, "Make new keys" does the same with an administrator login, for a lost or leaked key: new keys are made and tried first, then saved, and the keys Remora made earlier are deleted (a key you made by hand never is).
- **Switching:** a picker in the header (shown when there are several servers) opens the same page for another server. Other servers' pages are at `/s/<id>/…`, and each tab stays on its own server, so a change can never land on the wrong one.
- **All servers:** a page that shows every server's pools, alerts and what deserves a look side by side, and notices about the servers you are not looking at appear at the top of every page.
- **Alerts and the weekly summary** cover every server with one set of mail settings; each message names its server. A newly added server's first check only records what is already wrong.
- **Audit:** changes made on a server other than the primary are marked with the server. The Audit page filters by who, server, outcome, dates and text, and can download everything that matches, from the whole log, as a CSV file.
- **Files:** every server has its own file browser and its own writable list. The browser works through NFS mounts in Remora's pod, which can't mount by itself, so each added server's pools go into the deployment as volumes under `<REMORA_FILES_ROOT>-<id>` (for a server with the id `nas2` and `REMORA_FILES_ROOT=/files`: `/files-nas2/<pool>`). The Files page of a server that is not mounted yet prints the lines to add.
- A server has to offer the API version Remora is built for (shown on the Servers page when it does not).
- All servers share Remora's sign-in and its admin group.

## Making changes

Reads and writes use **two separate API keys**. The read-only key (`TRUENAS_API_KEY`) belongs to a
user with only the *Read-Only Administrator* role. Changes use a second key
(`TRUENAS_WRITE_API_KEY`) for a user that holds only the roles the features you want need, and
nothing else; without it Remora is read-only. Changes also need sign-in
([Security notes](#security-notes)) and an admin, and every one is audited.

What Remora can change, each behind its own checks and, mostly, a typed confirmation:

| Area | Changes | TrueNAS roles for the write key |
| --- | --- | --- |
| Shares | enable, disable, edit basic settings, create, delete (SMB and NFS) | `SHARING_SMB_WRITE`, `SHARING_NFS_WRITE` |
| iSCSI | create, edit and delete targets, extents, LUN links, portals, initiator groups and CHAP credentials; start, stop, restart and start at boot for the service (never the global settings) | `SHARING_ISCSI_WRITE` |
| NVMe-oF | create, edit and delete subsystems, namespaces, TCP ports, host NQNs and the links between them; start, stop, restart and start at boot for the service (never the global settings, never a DH-HMAC-CHAP key) | `SHARING_NVME_TARGET_WRITE` |
| S3 | create, change and remove buckets (the dataset and objects are kept); create, switch off, renew and delete access keys for ordinary accounts (the secret is shown once, never stored); the listen addresses, TLS certificate and region; start, stop, restart and start at boot | `SHARING_S3_WRITE` |
| Certificates | get a Let's Encrypt certificate (signing request and ACME, with a DNS authenticator that already exists in TrueNAS) and use it for the web interface | `CERTIFICATE_WRITE`, `SYSTEM_GENERAL_WRITE` |
| Apps | start, stop, upgrade, restart, update images, roll back, delete, install from the catalog | `APPS_WRITE` |
| Alerts | dismiss an alert and bring a dismissed one back | `ALERT_LIST_WRITE` (needs Full Admin on TrueNAS 27) |
| Snapshots | create, delete, roll back to the newest, clone, hold, release the hold, rename; create, edit and delete periodic tasks | `SNAPSHOT_WRITE`, `SNAPSHOT_DELETE`, `SNAPSHOT_TASK_WRITE` |
| Datasets | create, edit (quotas, compression, record size, sync, copies, comments…), delete an empty one; create a volume (zvol), make it larger (never smaller), delete an unused one; rename or move a filesystem that nothing uses, promote a clone; set or remove a user or group quota | `DATASET_WRITE`, `DATASET_DELETE` |
| Files | permissions, owner and access control lists | `FILESYSTEM_ATTRS_WRITE` |
| Users | create, edit and delete sharing accounts and groups only | `ACCOUNT_WRITE` |
| Services | start, stop and restart SMB and NFS, and set whether they start at boot | the share roles above |
| Restart and shut down | restart or shut a server down | a TrueNAS full administrator's login, typed each time and never kept |
| System updates | install the TrueNAS update on offer (no restart: you restart in TrueNAS) | `SYSTEM_UPDATE_WRITE` |
| Scrubs and pools | start and stop a scrub; create, edit and switch off a pool's scrub schedule; create a pool from free disks; change a pool (add a group or a log, cache or spare disk, replace, offline/online, attach/detach, remove a log, cache or spare, automatic TRIM) | `POOL_WRITE` |

Several of these roles allow more in TrueNAS than Remora uses (`POOL_WRITE` can destroy pools,
`ACCOUNT_WRITE` can set any user's password). **The allowlist, not the role, is what holds the
line**: Remora can only send the methods listed in `src/lib/server/truenas/allowlist.ts`, one by
one. Grant a role only if you want the feature behind it, and use a user that has nothing else.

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

Then run anywhere with `REMORA_FIXTURES=fixtures/v27.0.0 npm run dev`. Serial numbers,
job arguments and job credentials are stripped, but pool, dataset and host names are kept,
so `fixtures/` is gitignored. Copy the directory to another machine yourself if you need it there.

### Regenerating API types

```sh
npm run api:generate                          # version the box reports as current
npm run api:generate -- --api-version v27.0.0
npm run api:generate -- --offline             # from the committed schema/ only
```

This calls `core.get_methods` on the box, saves the raw schema to `schema/<version>/` and
writes `src/lib/api/generated/`. Commit both. Method shapes are never written by hand.

TrueNAS 27 lists only the methods a key may call, so with a read-only key the write methods are missing: their types come
from the earlier schema named in `schema/<version>/fill-from` (check their parameters in the box's API docs after a
version change), or regenerate with a full administrator's key and delete that file.

## Docker

```sh
docker build -t remora .
docker run --rm -p 3000:3000 --env-file .env remora
```

The image runs as a non-root user, listens on port 3000 and has a health check on `/healthz`.
It works with a read-only root filesystem (mount an `emptyDir` at `/tmp`). Behind a reverse
proxy, set `ORIGIN` to the public URL, e.g. `ORIGIN=https://remora.example.com`.

### Releasing the image

`.github/workflows/build.yml` runs on every push and pull request: type-check, the tests (on Linux), then
a build of the image and a smoke test that the server starts and answers `/healthz`. Pushing a version
tag (`git tag v0.7.3 && git push origin v0.7.3`) also publishes it as `ghcr.io/kreove/remora:0.7.3`,
refuses if the tag does not match `package.json` or the version was already published (published tags
are never overwritten), and prints the `image: …@sha256:…` line to pin in the deployment in the run
summary. Publishing uses the run's own `GITHUB_TOKEN`, so there is no secret to keep; the package must be
set to Public once in its GitHub settings so a cluster can pull it without a secret. The optional
repository secret `DOCKERHUB_TOKEN` only logs the run in to Docker Hub before it pulls base images, so
those pulls are not throttled. The actions it uses are pinned to commit SHAs and Dependabot proposes updates.

## Kubernetes

Any cluster works. The essentials: one replica (it holds one shared connection to the NAS), the
API key from a Secret, `TRUENAS_HOST` and `TRUENAS_TLS_FINGERPRINT` as plain env vars, probes on
`/healthz` (it answers whether or not the NAS is reachable, so a NAS outage never restarts the
pod), and a proxy that streams Server-Sent Events on `/api/live` without buffering. The pod
meets the `restricted` Pod Security level.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `TRUENAS_HOST` | yes, unless `REMORA_SERVERS_FILE` is set | Host name or IP of the NAS, optionally with `:port`. No scheme. Leave it out (with `REMORA_SERVERS_FILE` set) to run with no server in the deployment: the first server an admin adds on the Servers page, with "Make this the main server" ticked, becomes the main one (id `primary`) and keeps the main server's files, history and writable list. |
| `TRUENAS_API_KEY` | yes | Read-only API key. Never logged and never sent to the browser. |
| `TRUENAS_TLS_FINGERPRINT` | recommended | SHA-256 fingerprint of the NAS certificate. Without it, the certificate must chain to a trusted CA. |
| `TRUENAS_TLS_INSECURE` | no | `true` skips certificate checks. Only for throwaway test boxes. |
| `TRUENAS_API_VERSION` | no | API version for `api:generate` and `api:fixtures`, e.g. `v27.0.0`. |
| `REMORA_FIXTURES` | no | Serve recorded fixtures from this directory instead of a live box. |
| `TRUENAS_WRITE_API_KEY` | no | Key for changes: a TrueNAS user with only the roles of the features you want (see [Making changes](#making-changes)). Without it Remora is read-only. |
| `OIDC_ISSUER` | for sign-in | e.g. `https://login.microsoftonline.com/<tenant-id>/v2.0`. Setting any `OIDC_*` turns sign-in on. |
| `OIDC_CLIENT_SECRET_EXPIRES` | recommended with sign-in | The date (`YYYY-MM-DD`) the Entra client secret expires (App registrations → Certificates & secrets). Admins get a banner from 45 days before; after that date nobody can sign in. If Entra rejects the secret anyway, the sign-in error page says so instead of "failed". |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | for sign-in | The Entra app registration (redirect URI `<your URL>/auth/callback`, groups claim "Groups assigned to the application"). |
| `REMORA_ADMIN_GROUP` | for sign-in | Object id of the Entra group whose members may make changes. |
| `SESSION_SECRET` | for sign-in | At least 32 random characters; encrypts the session cookie (`openssl rand -base64 48`). |
| `REMORA_AUDIT_FILE` | recommended with writes | Appends the audit log to this file (e.g. `/data/audit.jsonl` on a persistent volume), flushed after every entry. If set and unwritable, changes are refused. Unset: audit lines go to stdout only and are lost with the pod. |
| `REMORA_FILES_ROOT` | for the Files page | The folder the Files page browses and changes (admins only; for a server added on the Servers page, the same path with `-<id>` added, such as `/files-nas2`). In the cluster it holds NFS mounts of the datasets, mirroring `/mnt` (`/files/minivault/...`); what is mounted read-only can't be changed. Unset: no Files page. |
| `REMORA_FILES_MOUNTS_ONLY` | in the cluster | `true`: the Files page writes only inside folders that are a mounted filesystem of their own, never to the container's own disk (the top level and the pool folders stay read-only), and never renames, moves or deletes a mounted dataset's own folder. Leave unset in development. |
| `REMORA_FILES_EXPORT_HOSTS` | optional | Comma-separated hosts (the cluster nodes). With it set, a dataset that is not on the Files page gets a "Create read-only export" button in the dataset editor: a read-only NFS share on its own path for exactly these hosts, no user mapping. Wildcards are refused. Unset: Remora shows what is missing but makes no exports. The pod mounts the dataset by itself once it is exported (NFS 4.2 mirror mounts under the two pool-root volumes), so nothing else is needed. |
| `REMORA_SETTINGS_FILE` | optional | Remora's own settings, one JSON file on a persistent volume (e.g. `/data/settings.json`). With it set, the Files page changes only the datasets on the **writable list**, which admins edit in the dataset editor ("Files page" section: writable, and whether the datasets below it count). The list only narrows what the mounts and the file server already allow; a read-only mount still wins. Changes are audited. Unset: the mounts alone decide. |
| `REMORA_FILES_WRITABLE_SEED` | optional | The writable list on the very first start, before the settings file exists: dataset names separated by commas, a trailing `*` meaning "and the datasets below" (e.g. `minivault/remora-scratch,vault/media*`). Ignored once the file exists. |
| `REMORA_SERVERS_FILE` | optional | Further TrueNAS servers, added on the Servers page, kept in one JSON file on a persistent volume (e.g. `/data/servers.json`, mode 0600): each server's name, host, pinned certificate fingerprint and API keys (the keys are never shown again). Unset: only the server in `TRUENAS_HOST`. See [Several servers](#several-servers). |
| `REMORA_SPACE_FILE` | optional | One JSON line per recorded sample of pool and dataset usage (e.g. `/data/space.jsonl` on a persistent volume), taken every 6 hours and kept for 400 days. It feeds the Space page's growth and forecast. Unset: kept in memory only and lost on restart. |
| `REMORA_CONSOLE_FILE` | optional | Where saved virtual-console (VNC) passwords are kept (mode 0600, write-only). Unset: `console-passwords.json` beside `REMORA_SERVERS_FILE` or `REMORA_NOTIFY_FILE`; with neither set a password cannot be saved. |
| `REMORA_NOTIFY_FILE` | optional | The email notification settings, including the SMTP password, in one JSON file (mode 0600, e.g. `/data/notify.json` on a persistent volume). Unset: the Notifications page says notifications are not set up. |
| `REMORA_DEV_USER` | no | Dev server only: act as a signed-in admin without an identity provider. |
| `PORT`, `HOST` | no | Listen address of the production server (default `0.0.0.0:3000`). |

## The Files page

TrueNAS's API can list folders but has no delete, rename, move, copy, upload or download that a
scoped key may use. So the Files page works on a folder of the Remora server itself,
`REMORA_FILES_ROOT`, and not through the TrueNAS API. In the cluster that folder holds **NFS
mounts of file03's datasets, mirroring `/mnt`** (for example `/files/minivault/media`), so:

- what can be seen and changed is exactly what is mounted, and a dataset mounted read-only
  can't be changed;
- file permissions are those of the NFS export's user mapping, not of the signed-in person: the
  files are changed as the one user the export maps Remora to;
- the top level shows the folders directly below the root as "drives" (the pools), with how
  full they are, and the root and the pools themselves can't be renamed, moved or deleted.

Rules built in, on top of admin sign-in and the same-origin POST that every change needs:

- Nothing is overwritten. A name that exists is a conflict: refused, or kept with a number
  (`name (2).txt`) when you choose "Keep both".
- Delete is for good (there is no recycle bin on an NFS mount); the dialog says so. A folder
  that contains another mounted dataset is never deleted or moved, because that would empty the
  other dataset.
- Symbolic links are shown as shortcuts but never followed, opened or traversed, and a path can
  never leave the root.
- Downloads of images, PDF, text, audio and video can show in the browser; everything else
  (including SVG and HTML) is always saved, never run.
- Every change is audited (who, which folder and items, outcome; never file contents), exactly
  like TrueNAS changes, and is refused if the audit log can't be written. Downloads are noted
  too.
- Uploads are streamed to disk under a temporary name and renamed only when complete, so a
  cancelled upload leaves nothing behind. The container sets `BODY_SIZE_LIMIT=Infinity` so large
  files can be uploaded; only signed-in admins' routes read request bodies.

Folders, and selections of several items, download as a **zip** that is built while it is sent: no size limit, nothing kept on the server, ZIP64 for files of 4 GiB and more, names in UTF-8, empty folders kept. Shortcuts and files Remora can't read are left out and listed in a `REMORA-NOTES.txt` at the top of the zip (as is a stop after 200,000 items).

**Preview pane** (button in the toolbar or Alt+P, remembered): select one file to see it. Images (including SVG, which is shown as a picture and can never run), PDF, audio and video play in the pane; text and code show their first 256 KiB as plain text (a file with an unknown name is looked at and shown if it is text); anything else shows its details (type, size, dimensions, modified, permissions, owner). Images and PDFs over 50 MiB are not fetched just to be shown. Opening a file's address always saves everything but a few safe types, and HTML is only ever shown as text. Previews are audited too (`files.preview`, once per person and file every ten minutes).

**Permissions and owner** (Properties, admins only): the dialog shows the owner, group and the nine rwx bits as TrueNAS reports them, and changes them through TrueNAS (`filesystem.setperm` / `filesystem.chown`, run as jobs), so it works on every dataset, including the ones mounted read-only here. It needs the write key to hold `FILESYSTEM_ATTRS_WRITE`. Only plain permissions: no setuid/setgid/sticky, and an item with an ACL, a shortcut, a pool or a system dataset is refused (`stripacl` is never sent). "Apply to everything inside" for folders is off by default, asks for confirmation and stays inside that one dataset. Changes are audited with the new mode and owner.

**Access control lists** (Properties, below the permissions): "Show ACL" reads the item's ACL from TrueNAS and edits it as a list. NFSv4 ACLs (the SMB-style datasets) show every entry with allow/deny, who, a permission level (Full control, Modify, Read, Traverse, or Custom) and, under Details, all 14 permission bits and the inheritance flags; entries can be added, removed and moved up and down (they are checked top to bottom), and the two ACL flags (protected, auto-inherit) can be set. POSIX ACLs show owner, group, everyone else, mask and named users and groups with r/w/x, and a folder's default entries (what new items inside start with). Changes go through TrueNAS (`filesystem.setacl`, a job) and need the same `FILESYSTEM_ATTRS_WRITE` role. Limits: the ACL type is never converted, owner and group are not touched, an ACL is never stripped (`stripacl` and `traverse` are never sent), and a pool, a system dataset or a shortcut is refused. "Apply to everything inside" replaces the ACL of everything in that one dataset, asks for confirmation, and for POSIX needs default entries (TrueNAS's rule). Changes are audited with who got what (one line, names and levels).

## Notifications

Admins can have Remora email them (Notifications page; it needs `REMORA_NOTIFY_FILE` and an SMTP server). Settings,
including the SMTP password, are kept in that file: the password is write-only (it is never shown again or sent
back to the browser, and never written to the audit log). Use **Send a test message** after setting it up.

What it can report, each kind switched on or off on its own: a pool getting full (80% / 90%) or forecast to fill
within 60 days, a pool that is not healthy, new TrueNAS alerts at or above a level you choose, a stopped service that
shares need, a network port that is down, certificates (and the sign-in client secret) about to expire, apps with an
update, failed snapshot tasks, hot disks and disk errors, and datasets nearing their quota.

How it behaves: it checks every minute; a problem must be there on two checks in a row before it is mailed, and gone on
two before "resolved" is; each is mailed once (again if it gets worse). Switching a kind on only records what is
already wrong, so you are not flooded. Nothing is concluded while TrueNAS can't be reached. Optionally it also sends a
**weekly summary** (day, hour and time zone are settings) with how full each pool is, how fast it is growing, what needs
a look and which updates are waiting.

## Security notes

- **Sign-in (Entra ID / OIDC).** Once configured, every page requires it; members of
  `REMORA_ADMIN_GROUP` may make changes, everyone else is read-only. If sign-in is only
  partly configured, Remora locks everything instead of opening up. Without sign-in
  configured, anyone who can reach Remora can see the dashboard, and **changes are
  impossible**.
- Reads and writes use **separate API keys and connections**. Each connection may only
  call the methods on its own allowlist (`src/lib/server/truenas/allowlist.ts`), checked
  before anything is sent to TrueNAS. Write methods are listed one by one.
- Every change is audited: who, what, which object, outcome. A `requested` entry is written
  before the call and the outcome after it, as `[audit]` lines on stdout and, with
  `REMORA_AUDIT_FILE`, in a file that is flushed to disk after each entry. If that file can't
  be written, changes are refused. Admins see recent entries on the Audit page.
- An app's `config` and `notes` (which can hold passwords) are never fetched.
- Other things Remora never reads, because the page would never need them: password hashes and SSH keys of accounts, disk serial numbers, the private keys and bodies of certificates, MAC addresses, and the names of files that NFS clients have open.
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

## License

[MIT](LICENSE).
