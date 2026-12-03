# Remora: a companion UI for TrueNAS SCALE

Project name: **Remora**. A remora is a small fish that attaches to a shark and travels along with it, just as this UI runs alongside TrueNAS.

Spec exported from the Claude doc "Building a better TrueNAS SCALE web UI" (Dec 3, 2026).

## Short answer

Yes, a faster alternative web UI for TrueNAS SCALE is possible, and the move to a WebSocket-only API makes it easier than before. Building a UI is not the hard part. The hard parts are limiting how much of TrueNAS to cover, and accepting that some slowness comes from the middleware itself, which no frontend can fix.

## Why it's feasible

The built-in UI is just one client of the middleware API. Since 25.04 that API has been versioned JSON-RPC 2.0 over WebSocket, numbered alongside each TrueNAS release ([TrueNAS API docs](https://www.truenas.com/docs/scale/27/api/)). Any other client can connect to it the same way.

- **iX shows this themselves.** The official Angular WebUI can run as a Docker container pointed at any TrueNAS box through a `TNIP` variable ([truenas/webui](https://www.github.com/truenas/webui)).
- **There's only one API to target now.** The REST API was deprecated in 25.04 and removed in TrueNAS 26 ([REST API notice](https://www.truenas.com/docs/api/rest.html)).
- **It's built for real-time updates.** The server pushes notifications such as `collection_update` ([JSON-RPC reference](https://api.truenas.com/v24.10/jsonrpc.html)), so a UI can subscribe and update in place without re-fetching whole lists.

## Where the current UI feels slow

Most of the sluggishness can be fixed in the frontend. Slow middleware calls are the exception: a new UI can hide their wait but can't shorten it.

| Cause | Fixable in a new UI? | How |
| --- | --- | --- |
| Fetching every field of every object | Yes | Use `select`, `limit` and `offset` in query options, e.g. 6 fields per dataset instead of every ZFS property |
| Rendering big lists in full | Yes | Virtualized tables, so thousands of snapshots scroll smoothly |
| Waiting on the server after each click | Yes | Optimistic updates and a client-side cache such as TanStack Query |
| Slow navigation through menus | Yes | A Ctrl+K command palette ("snapshot tank/media", "restart SMB") and keyboard shortcuts |
| Polling for jobs and stats | Yes | Subscribe to job progress and realtime reporting events |
| Slow middleware calls (big dataset trees, SMART-heavy disk queries, huge snapshot lists) | Partly | Cache, lazy-load and show skeletons; the call itself takes as long as it takes |

## Architecture

Build a separate companion app that reaches the middleware through a small proxy. Don't replace the bundled UI.

```
                 +------------------- What you build -------------------+
                 |        (TrueNAS app, or Kubernetes via Argo CD)      |
+-----------+    |  +----------------------+    +--------------------+  |    +--------------------+
| Browser   |--->|  | Your web UI          |--->| Backend proxy      |--+--->| TrueNAS box(es)    |
| Ctrl+K    |    |  | SvelteKit or React   |    | holds the API key  |  |    | JSON-RPC 2.0       |
| live data |    |  | TanStack Query/Table |    | caches slow calls  |  |    | over WebSocket     |
+-----------+    |  | typed API client     |    | combines calls     |  |    | pinned API version |
      |          |  +----------------------+    +--------------------+  |    +--------------------+
      |          +------------------------------------------------------+              ^
      | rare tasks                                                                     |
      +------> Official TrueNAS UI (deep links: pool creation, disks, VMs) ------------+
```

1. **A companion UI, not a replacement.** The root filesystem is read-only and every update overwrites the bundled UI. Run yours as a TrueNAS app or on Kubernetes, which also makes managing several NAS boxes from one UI straightforward.
2. **A thin backend proxy.** It keeps the API key out of the browser, avoids origin and CORS issues, caches slow queries and combines several calls into one response.
3. **A typed client generated from the API schema.** The API docs are generated from the middleware source. Generate TypeScript types from the schema and pin to a version endpoint such as `/api/v26.0`, so an upgrade doesn't break you silently.
4. **A light frontend.** SvelteKit or React with TanStack Query and TanStack Table, both much smaller than the current Angular bundle.

## How it could look

One screen answers "is everything healthy?" without a click: live tiles, a fast dataset table and running jobs, with a command palette across the top.

```
+--------------+----------------------------------------------------------+
| > Overview   | [ Search or run a command: snapshot, restart SMB ... Ctrl K ] |
|   Storage    |                                                          |
|   Datasets   | [Pool usage] [Throughput] [ARC hit rate] [Alerts]        |
|   Shares     |                                                          |
|   Apps       | Datasets                  virtualized, updates pushed live |
|   Snapshots  | Name              Used    Snapshots   Last snapshot      |
|   Replication| ------------------------------------------------------   |
|   Alerts     | ...rows...                                               |
| ------------ |                                                          |
| Other NAS    | [ Replication job running  =======-----   job tray ]     |
+--------------+----------------------------------------------------------+
```

The tiles, table and job tray update from server push events, not polling. The sidebar can switch between several NAS boxes.

## Effort

Aim for the 80% you use every week, and link to the right page in the official UI for anything rare. Matching every feature isn't realistic: there are hundreds of API namespaces, and iX has a full team on their UI.

| Phase | Scope | Rough effort |
| --- | --- | --- |
| 1. Read-only live dashboard | Pools, datasets, alerts, jobs, throughput | A weekend to a week |
| 2. Daily write operations | Snapshots and rollbacks, shares, app start/stop/update, replication status, dataset editor | 1–3 months of evenings |
| 3. Leave in the official UI | Pool creation, disk replacement, directory services, certificates, VMs | Not worth rebuilding |

Disk replacement and pool layout especially aren't worth the risk of a homemade wizard.

## Things to watch

- **API changes between releases.** Methods get deprecated and removed. For example, `pool.is_upgraded` is gone in TrueNAS 27, and the `pool.scrub` methods are deprecated in favor of `zpool.scrub.run` ([deprecations](https://www.truenas.com/docs/scale/27/gettingstarted/deprecations/)). Pin the API version, and regenerate the types when you upgrade.
- **Permissions.** Log in as a real user or with a scoped API key, never root, so the server's role-based access control does the enforcement. A read-only key is enough for phase 1.
- **Overlap with TrueNAS Connect.** iX is building its own cloud-hosted management layer, with logins through Google or GitHub OAuth ([announcement](https://forums.truenas.com/t/introducing-truenas-connect/55495)). A self-hosted, LAN-only, multi-NAS UI is still a reasonable niche, but check whether Connect covers what you need.
- **Contributing upstream instead.** The official web UI is GPLv3 and iX accepts community code ([contribution guide](https://www.truenas.com/docs/contributing/webuicode)). Choose that route to make things like dataset tables faster for everyone, rather than building a parallel UI.

## Sources

- [TrueNAS API reference (27)](https://www.truenas.com/docs/scale/27/api/)
- [TrueNAS REST API removal notice](https://www.truenas.com/docs/api/rest.html)
- [JSON-RPC 2.0 over WebSocket API](https://api.truenas.com/v24.10/jsonrpc.html)
- [TrueNAS 27 feature deprecations](https://www.truenas.com/docs/scale/27/gettingstarted/deprecations/)
- [truenas/webui on GitHub](https://www.github.com/truenas/webui)
- [Web UI code contributions](https://www.truenas.com/docs/contributing/webuicode)
- [Introducing TrueNAS Connect](https://forums.truenas.com/t/introducing-truenas-connect/55495)
