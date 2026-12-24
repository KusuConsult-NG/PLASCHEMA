# SIP bridge: PLASCHEMA's PBX line → the voice assistant

## What it does

Most PBXs only deliver calls to a device **registered** as one of their
extensions. ElevenLabs cannot register to a PBX, and the server's own voice
line listens on a local AudioSocket, so this Asterisk bridge sits between them:

```
caller → PLASCHEMA's line → PLASCHEMA's PBX ──(registered extension, UDP)──▶ THIS BRIDGE
        ├─ LOCAL_VOICE=1 ─▶ AudioSocket 127.0.0.1:9092 ─▶ the API's voice line
        └─ fallback / LOCAL_VOICE=0 ─▶ ElevenLabs agent (TCP 5060, TOLLFREE_E164)
```

It registers as the extension in `bridge.env`, takes every call the PBX
delivers, rewrites the caller's number to E.164 (`0803…` → `+234803…`, so staff
can call back), and answers. If no line can take the call the caller hears
"all circuits are busy" instead of dead air. Callers beyond
`MAX_CONCURRENT_CALLS` wait in a queue and get a callback if it runs too long
(see `bridge.env.example`).

With `LOCAL_VOICE=1`, calls to enrollees are rung from here too (`outgoing.sh`,
started by the container; the native `setup.sh` install does not start it). The
PBX account must be allowed to make outgoing calls.

PLASCHEMA's PBX account, extension and phone number are **not set up yet**.
Leave those values empty until PLASCHEMA's own exist. Never use the
customer-care project's PBX, extension, numbers or ElevenLabs agent (see
`AGENTS.md`).

The config's PBX names (`ALPHATECH_*` variables, the `alphatech-reg`
registration, the `[from-alphatech]` context) are inherited from the forked
platform. They work for any PBX that registers an extension over SIP.

## Set up

On the single server the bridge runs as the `bridge` container
(`deploy/single-server/`), enabled when `bridge.env` exists. On its own server:

1. **A server** with Ubuntu 24.04 (or 22.04) and a **public IPv4**, from an
   approved provider (`AGENTS.md` lists the banned ones). 1 vCPU / 1 GB is
   enough for about 30 concurrent calls; 2 vCPU / 2 GB for 100. In the
   provider's firewall, allow UDP+TCP **5060** and UDP **10000–20000**.

2. **Copy this folder to it and fill in `bridge.env`**:
   ```bash
   scp -r infra/sip-bridge root@SERVER_IP:/opt/
   ssh root@SERVER_IP
   cd /opt/sip-bridge && cp bridge.env.example bridge.env && chmod 600 bridge.env && nano bridge.env
   ```
   - `ALPHATECH_HOST`, `ALPHATECH_IP`, `ALPHATECH_EXTENSION`,
     `ALPHATECH_PASSWORD`: PLASCHEMA's PBX account, from its telephony provider.
   - `ELEVENLABS_SIP_PASSWORD` and `TOLLFREE_E164`: PLASCHEMA's own ElevenLabs
     phone number and its inbound trunk password, if ElevenLabs is the fallback.
   - `LOCAL_VOICE_SECRET` and `SIP_BRIDGE_SECRET`: the same values as in the
     API's environment.

3. **Install**: `sudo ./setup.sh` installs Asterisk, renders the config, opens
   the firewall, starts it, and prints the status. **"Registered"** next to
   `alphatech-reg` means the PBX now sends calls here.

4. **If ElevenLabs is the fallback**, add the server's public IP to the phone
   number's inbound *allowed addresses* in ElevenLabs. Without it ElevenLabs
   refuses the calls.

5. **Call PLASCHEMA's line.** `sudo ./check.sh` shows registration, live calls
   and the last log lines.

## When it does not work

| `check.sh` shows | Meaning | Fix |
|---|---|---|
| `alphatech-reg … Rejected` | The PBX refused the password | Check `ALPHATECH_PASSWORD`; ask the provider to confirm the extension can register from the server's IP |
| `… Unregistered` / timeouts | Can't reach the PBX | Provider firewall: allow UDP 5060 outbound/inbound |
| Registered, call rings, then busy message | No line took the call | Local voice: check `LOCAL_VOICE_SECRET` and that the API is up. ElevenLabs: server IP missing from allowed addresses, or wrong `ELEVENLABS_SIP_PASSWORD` |
| Call connects, no audio | RTP blocked or NAT | Open UDP 10000–20000; set `PUBLIC_IP` explicitly in `bridge.env` |

## What is verified, and what is not

The repository's tests read the dialplan and render script as written
(`apps/api/test/sip-bridge-template.spec.ts`). The tests that load them in a real
Asterisk (`sip-bridge-asterisk.spec.ts`, `voice-local-asterisk.spec.ts`,
`voice-local-sip.spec.ts`) are skipped unless Asterisk is installed and their
`*_E2E=1` flag is set.

NOT verified for PLASCHEMA: registration to a real PBX, or a real call. Neither
is possible until PLASCHEMA's own line exists; step 3's "Registered" and step
5's call are those proofs.
