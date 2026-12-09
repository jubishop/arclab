---
status: current
---

# Deployment

ARC Lab runs at https://arclab.jubishop.com on the shared Hetzner VPS, behind
Cloudflare Access that admits only the owner's Google account. vps-infra's
`vps-mgmt` and `cloudflare-mgmt` skills and its `memory/vps.md` and
`memory/cloudflare.md` cover the server, SSH, Caddy, DNS, and Access; this
page covers only what is specific to ARC Lab.

## Production

| Piece | Value |
| --- | --- |
| Code | `/opt/arclab`, root-owned and read-only to the app |
| Database | `/var/lib/arclab/arclab.db`, the service's `StateDirectory`, mode 0700 |
| Service | `arclab.service` ([unit](../ops/arclab.service)), user `arclab`, on `127.0.0.1:3080` |
| Game data | `arclab-import.timer` and [`arclab-import.service`](../ops/arclab-import.service), weekly; see [Game data](#game-data) |
| Images | the release's `public/images/items`, plus `/var/lib/arclab/images/items` for images the import downloaded since |
| Runtime | the VPS's shared latest-LTS Node, `/opt/node/current` |
| Proxy | Caddy's `arclab.jubishop.com` block, with a Cloudflare Origin CA certificate validated under Full (strict) |
| Access | Cloudflare Access app `ARC Lab`, ID `fe99e4cb-9efd-4a6c-909d-b2f4f400c809`, policy `Owner only` |

vps-infra's runtime, Caddy, and reboot jobs restart and check the service
along with the other apps.

## Deploy

```sh
bin/deploy origin/main
```

[`bin/deploy`](../bin/deploy) ships a commit's tracked files, never the
working tree, to `/opt/arclab` over the VPS's tailnet address, so Tailscale
must be connected. It then runs `npm ci --omit=dev` with the shared runtime
and [`ops/install-service.sh`](../ops/install-service.sh), which installs the
units, enables the import timer, restarts the app, and fails unless it answers
locally. Deploy after
pushing a change to code, dependencies, views, assets, or `ops/`; text-only
changes need no deploy. Pushes don't deploy on their own.

To roll back, deploy the previous good commit.

## Database

Production's database is canonical: it holds the saved stash, any edits made
on the site, and the game data the weekly import keeps current. `db/arclab.db`
in Git is the development copy and the seed.
The first install seeded production from it on December 9, 2026, and
`ops/install-service.sh` seeds it again only if the production file is
missing. Deploys never overwrite it. Nothing backs it up: the game data comes
from the wiki and Git, so only the saved stash and site edits would be lost.

The app refuses to start when `ARCLAB_DB` names a missing file, rather than
serving an empty database.

## Game data

The owner chose on December 9, 2026 to refresh production's game data weekly
and unattended. `arclab-import.timer` runs
[`scripts/import-game-data.js`](../scripts/import-game-data.js) each Thursday
around 11:00 UTC against production's database, as the app's user, while the
app keeps serving; the database's busy timeout lets requests wait out its
write transaction. It overwrites site edits to any item the wiki lists, never
deletes an item, and leaves the stash alone. Images for new items go to
`/var/lib/arclab/images/items`, since the release is read-only, and responses
are cached in `/var/cache/arclab`.

Each finished import records its time, which the site's footer shows; after
15 days without one, the footer warns that the refresh may be failing. Read
the last run's output, including where the two sources disagree, with
`journalctl -u arclab-import`. To refresh now:

```sh
ssh root@100.91.85.40 'systemctl start arclab-import.service'
```

Running the script locally updates only `db/arclab.db`; commit it and any new
images in `public/images/items` to refresh the development copy and seed.

## Check status

```sh
ssh root@100.91.85.40 'systemctl status arclab --no-pager'
ssh root@100.91.85.40 'journalctl -u arclab --since "1 hour ago" --no-pager'
ssh root@100.91.85.40 'systemctl list-timers arclab-import.timer --no-pager'
```
