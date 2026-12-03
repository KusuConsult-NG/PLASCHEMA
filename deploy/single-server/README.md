# The whole platform on one server

Everything runs on one Ubuntu server: the database, Redis, Qdrant, the API,
the staff dashboard, HTTPS, the call bridge, uploaded files and the nightly
backups. Nothing depends on a hosted platform (Render and Supabase are not used).

```
Internet ──443/80──▶ Caddy (HTTPS, automatic certificate)
                       ├─ /api/*, /socket.io/*, /telephony/stream/*  ──▶ API
                       └─ everything else                             ──▶ dashboard
                     API ──▶ PostgreSQL · Redis · Qdrant · files volume   (internal only)
Alphatech PBX ──5060 + UDP 10000–20000──▶ call bridge (Asterisk) ──▶ ElevenLabs
```

Only ports 80 and 443 (Caddy) and the call ports (5060, UDP 10000–20000) are
open to the internet. The database, Redis, Qdrant, the API and the dashboard
have no public port at all.

## The server

| | Minimum |
|---|---|
| CPU / memory / disk | 4 vCPU, 8 GB RAM, 100 GB SSD |
| System | Ubuntu 24.04 (22.04 also works) |
| Address | A **fixed** public IPv4 address (ElevenLabs only accepts calls from addresses you list) |
| Bandwidth | About 20 Mbit/s each way for 100 simultaneous calls |

The bandwidth figure is arithmetic, not a measurement: a G.711 call is about
87 kbit/s each way including packet overhead, and every call crosses the server
twice (PBX → bridge → ElevenLabs), so 100 calls ≈ 17.4 Mbit/s each way.

The call bridge gets four times the CPU share of everything else, so a busy
dashboard or a large upload cannot make a call stutter.

## First-time setup

1. **DNS.** Create an A record for the domain the platform will use (for
   example `care.example.gov.ng`) pointing at the server's public IP. Caddy cannot
   obtain the HTTPS certificate until this resolves. **If ports 80/443 will
   not be open to everyone, skip this and follow "No open web ports: a named
   Cloudflare Tunnel" below instead.**

2. **Get the code and prepare the server** (as root):

   ```bash
   git clone -b main https://github.com/KusuConsult-NG/PLASCHEMA.git /opt/plaschema
   ```

   ```bash
   cd /opt/plaschema/deploy/single-server && sudo ./install.sh
   ```

   This installs Docker, rclone and the firewall rules, and schedules the
   nightly backup (02:30, Nigerian time).

3. **Settings.** Copy the template and fill it in:

   ```bash
   cp server.env.example server.env && chmod 600 server.env && nano server.env
   ```

   Fill in PLASCHEMA's own values. `ENCRYPTION_KEY` matters most: every
   stored WhatsApp and phone-line credential is encrypted with it, so keep it
   safe; changing it later leaves every stored credential unreadable.

4. **Call bridge settings** (only if this server will also carry the
   toll-free line):

   ```bash
   cp ../../infra/sip-bridge/bridge.env.example ../../infra/sip-bridge/bridge.env && chmod 600 ../../infra/sip-bridge/bridge.env
   ```

   Fill it in exactly as on the current bridge server. While this file exists
   the bridge runs; without it, it does not.

5. **Start it:**

   ```bash
   ./deploy.sh
   ```

   It builds everything, updates the database schema, adds the booking
   overlap constraint, starts all services and checks
   `https://YOUR-DOMAIN/api/health` through Caddy. It stops with the reason
   if any step fails.

6. **The first platform operator** (on a fresh database; skip when moving
   existing data, which brings its operators with it):

   ```bash
   docker compose --env-file server.env exec api node scripts/grant-platform-admin.js someone@agency.gov.ng --apply
   ```

## No open web ports: a named Cloudflare Tunnel

For a server whose firewall must not accept web traffic from everyone (the
MTN Cloud server). The tunnel connects **out** to Cloudflare, and the
dashboard, the API, WhatsApp and ElevenLabs' webhooks all come back in through
it. Cloudflare holds the HTTPS certificate, so ports 80 and 443 stay closed.
The phone ports (5060, UDP 10000–20000) are separate and are not carried by
the tunnel.

**What you need:** a free Cloudflare account, and the domain (or the
subdomain the platform will use) with its DNS managed by Cloudflare.

**1. Create the tunnel in Cloudflare.** Dashboard → **Zero Trust** →
**Networks** → **Tunnels** → **Create a tunnel** → **Cloudflared**. Name it
(e.g. `mtn-server`). On the install page, copy the **token**: the long value
after `--token` in any of the install commands. Do not run those commands;
the server runs the tunnel itself.

**2. Give it the public hostname.** Next page, **Public Hostname**:

| Field | Value |
|---|---|
| Subdomain / Domain | the address the platform will use, e.g. `contact` + `plateaustate.gov.ng` |
| Service type | `HTTP` |
| URL | `caddy:8080` |

Save. Cloudflare creates the DNS record itself.

**3. On the server**, in `server.env` (`sudo nano server.env`):

```
DOMAIN=helpline.example.gov.ng
CLOUDFLARE_TUNNEL_TOKEN=<the token>
CADDY_PUBLIC_SITE=http://:8081
```

The token is a secret: whoever holds it can serve your domain. Paste it only
into `server.env`, never into chat or a ticket.

**4. Deploy:**

```bash
sudo ./deploy.sh
```

It starts the tunnel and checks `https://DOMAIN/api/health` end to end, out
through Cloudflare and back down the tunnel. Only once that answers does it
remove the temporary quick tunnel (`ace-tunnel`), so a mistake in the new one
never leaves the server unreachable. In Cloudflare, the tunnel then
shows **Healthy**.

**5. Close the web ports** in the cloud firewall: delete the TCP 80, TCP 443
and UDP 443 inbound rules. Nothing depends on them any more.

Three Cloudflare settings to leave alone for this hostname: **Bot Fight
Mode**, **Under Attack mode** and any **WAF challenge**. Each answers a
machine with a challenge page, and Meta's and ElevenLabs' webhooks are
machines: messages and call records would stop arriving with nothing on this
server saying why. Uploads are limited to 100 MB by Cloudflare's free plan,
above the API's own 50 MB.

Tunnel logs: `docker compose --env-file server.env logs --tail 50 tunnel`.

## What a deploy checks first

`./deploy.sh` changes nothing until every one of these passes (`release.sh`):

1. **The commit is on `main`** as GitHub has it. A feature branch, or a local commit, is refused even when its CI passed: merge it through a pull request first. `DEPLOY_BRANCH` names another deploy branch.
2. **CI passed for this exact commit**, with every required job present and green: `build-and-test` and `disaster-recovery-drill` (`REQUIRED_CI_CHECKS`). Missing, skipped, failed or still-running jobs stop the deploy, and so do uncommitted changes. A private repository needs a read-only token in `.deploy-github-token` (chmod 600) with "Checks: read".
3. Backups are readable, a backup of the live data is taken, and the language model check and the call replay pass in the new image. After the restart, a test call must pass or the release is rolled back.

`DEPLOY_ALLOW_UNMERGED=1` and `DEPLOY_ALLOW_RED_CI=1` skip the first two checks. They are for emergencies only and need the owner's go-ahead (`AGENTS.md` §3).

## Day to day

| Task | Command (in `deploy/single-server`) |
|---|---|
| Deploy an update | `git checkout main && git pull && ./deploy.sh` |
| What is running | `docker compose --env-file server.env ps` |
| Logs | `docker compose --env-file server.env logs -f api` (or `web`, `caddy`, `bridge`, `tunnel`) |
| Bridge status | `docker compose --env-file server.env exec bridge /opt/bridge/check.sh` |
| Back up now | `./backup.sh` |
| Last night's backup | `systemctl status ace-backup` |
| Restore a backup | `./restore.sh backups/STAMP --replace-everything` |
| Reset an officer's password | `docker compose --env-file server.env exec api node scripts/set-user-password.js` |

**Backups** hold the database (`database.dump`) and every uploaded file
(`files.tar.gz`), each read back after it is written, with checksums. They are
kept for `BACKUP_KEEP_DAYS` on the server and copied to `BACKUP_REMOTE`, an
rclone destination configured once with `rclone config` (S3-compatible
storage, Google Drive, or another server over SFTP). Without `BACKUP_REMOTE`
every backup says, in its log, that it exists only on this server. Qdrant is
not backed up: Knowledge & FAQs → Rebuild search index rebuilds it from the
database.

**A recorded greeting before the assistant**: put an 8 kHz mono WAV in
`bridge/sounds/`, for example `intro.wav`, set `INTRO_SOUND=/opt/bridge/sounds/intro`
in `infra/sip-bridge/bridge.env`, and run `./deploy.sh`.

**A network that inspects TLS.** If the build fails with
`SELF_SIGNED_CERT_IN_CHAIN`, set `EXTRA_CA_CERT` in `server.env` to the
network's CA certificate. It is used for the build and by the running API, and
certificate checking stays on.

**The server's own voice line** (answering calls here instead of ElevenLabs)
is off until it has passed the live-call checks. How to switch it on and test
it on this setup: `PHASE3.md` in this folder.

## What has and has not been proven

Tested on a trial run of this exact setup (Docker, `trial.localhost`):
the build, `./deploy.sh` from nothing and again on top of itself, sign-in and
the dashboard in a browser through Caddy (API calls and live sockets on the
one HTTPS address), Twilio's media-stream path reaching the API, uploading and
downloading a document through a signed link, a tampered link refused, the
document worker reading the file from disk, backup → deliberate deletion →
restore, a failed off-server copy reported as a failure, and the call bridge
taking a simulated inbound call (answered, greeting played, ElevenLabs dialled,
the fallback message played when that failed).

Not yet proven, and only provable on the real server: a real call through the
containerised bridge to ElevenLabs, a real Let's Encrypt certificate (the
trial used Caddy's own), and `install.sh` on a fresh server.
