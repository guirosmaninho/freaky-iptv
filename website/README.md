# Freaky IPTV website & anonymous telemetry service

This directory contains the public website, privacy policy, anonymous telemetry
API (`telemetry-server/`), and Cloudflare Access-protected admin dashboard
(`admin/`). Download links default to the latest GitHub release and resolve
direct platform installers from the GitHub Releases API in the browser (cached
in `sessionStorage` with automatic fallback to the releases page), so
publishing an application release does not require rebuilding the website.

## Local preview

The telemetry server only serves the API and `/admin`; nginx serves the static
site and maps clean URLs such as `/privacy` and `/pt` to their `.html` files.

**Full stack (closest to production):** run Docker Compose with a throwaway
ingress network.

```sh
cd website
docker network create freaky-local-ingress
FREAKY_INGRESS_NETWORK=freaky-local-ingress docker compose -p freaky-local up --build
```

The site is not published on a host port; attach a container to the ingress
network (for example `docker run --rm --network freaky-local-ingress curlimages/curl http://freaky-iptv-site:8080/`)
or add a temporary `ports: ["127.0.0.1:8080:8080"]` override. Remove everything
with `docker compose -p freaky-local down -v && docker network rm freaky-local-ingress`.

**Telemetry API and admin dashboard only:**

```sh
cd website
TELEMETRY_DEV_BYPASS_ACCESS=1 TELEMETRY_DB_PATH=/tmp/freaky-telemetry.sqlite node telemetry-server/index.cjs
```

Open `http://127.0.0.1:8081/admin`. `TELEMETRY_DEV_BYPASS_ACCESS=1` is for
local development only; the server refuses to start with it when
`NODE_ENV=production` (the container default). Without Cloudflare Access
variables configured, `/admin` and `/api/v1/admin/*` fail closed with HTTP `503`.

**Static pages only:** `python3 -m http.server 8080 --bind 127.0.0.1` works for
`/index.html`, `/privacy.html`, `/pt.html` and the other `.html` files, but not
for the extensionless URLs or the live statistics API.

## Docker and Dockhand

`compose.yaml` builds two unprivileged containers with read-only root file
systems, all Linux capabilities dropped, `no-new-privileges`, memory/CPU/PID
limits, log rotation (3 × 10 MB per container) and health checks. Base images
are pinned to exact versions and digests in the Dockerfiles.

- `freaky-iptv-site` (`nginx-unprivileged`): serves the static public site and
  proxies `/api/*` and `/admin*` to `freaky-iptv-telemetry` over an internal
  bridge network (`telemetry_internal`). It starts after the telemetry service
  is healthy and exposes `/healthz`. Access logs use a format without client
  addresses, user agents, referrers or query strings, and are disabled for
  `/api/v1/telemetry/`. HTML revalidates on every request and links CSS/JS
  with a content version that the Docker build adds; images and fonts are cached
  for 30 days, so replace them under new file names.
- `freaky-iptv-telemetry` (`node` Alpine): zero-dependency Node.js 24 server
  using built-in `node:sqlite` backed by the named volume `telemetry_data`
  (`/data`). Application files are read-only; only `/data` is writable.

`freaky-iptv-site` joins an existing external Docker network (defaulting to
`ingress`); set `FREAKY_INGRESS_NETWORK` to your external ingress network
name. The network must already exist and the Cloudflare tunnel connectors must
be attached to it.

### Trusted Cloudflare headers

nginx forwards `CF-Connecting-IP` (used only for in-memory rate limiting) and
`CF-IPCountry` (aggregate country counts) only when the request comes from a
peer listed in `FREAKY_TRUSTED_PROXY_CIDRS`. The default trusts all private
ranges (`10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`), which includes every other
container on the shared ingress network. In production, give the cloudflared
connector a fixed address on the ingress network and set, for example:

```env
FREAKY_TRUSTED_PROXY_CIDRS=172.30.0.10/32
```

An invalid entry stops the site container at start-up.

### Abuse limits and backups

The telemetry server bounds each heartbeat by the wall time since that
session's previous heartbeat (first heartbeat: 330 s and about 2 GB), honours
install/day/week/month flags once per session and period, and limits requests
per IPv4 address or IPv6 /64 (90/min overall, 30 heartbeats/min, 20 new
sessions per 10 min) plus a global ceiling (`TELEMETRY_GLOBAL_RATE_LIMIT`,
default 6000 accepted requests/min). Crash groups are capped at 200 new
signatures per day and 2000 rows in total.

Once a day the server writes `telemetry-YYYY-MM-DD.sqlite` to
`TELEMETRY_SNAPSHOT_DIR` (default `/data/snapshots`, on the same volume) and
keeps the newest `TELEMETRY_SNAPSHOT_KEEP` copies (default 14). Snapshots omit
presence tokens and duplicate-event IDs. To survive loss of the data volume,
mount a separate volume or host path at the snapshot directory and back it up.
Set `TELEMETRY_SNAPSHOT_DIR=off` to disable snapshots. To roll back, stop the
telemetry container, replace `/data/telemetry.sqlite` (and delete its `-wal`
and `-shm` files) with a snapshot, and start it again.

For a Dockhand Git stack, select this repository and branch, use
`website/compose.yaml`, verify that the build context resolves to `website/`,
and configure the environment variables below.

## Cloudflare Access setup (for `/admin`)

1. Open **Cloudflare Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Create an application covering both paths on `freakyiptv.guirosmaninho.com`:
   - `freakyiptv.guirosmaninho.com/admin*`
   - `freakyiptv.guirosmaninho.com/api/v1/admin/*`
   Keep `/`, `/privacy`, `/api/v1/public/stats`, `/api/v1/health` and `/api/v1/telemetry/*` **public** (not behind Access).
3. Add an **Allow** policy restricted to your email address (or GitHub / Passkey identity).
4. Copy the **Application Audience (AUD) Tag** and your team domain (e.g. `yourteam.cloudflareaccess.com`) into your Dockhand stack environment:

```env
CF_ACCESS_TEAM_DOMAIN=yourteam.cloudflareaccess.com
CF_ACCESS_AUD=<your-cloudflare-access-aud-tag>
CF_ACCESS_ALLOWED_EMAILS=you@example.com
```

The telemetry server cryptographically verifies the `Cf-Access-Jwt-Assertion`
RS256 JWT against `https://<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`, checks
the `aud`, `iss`, `exp`, and `email` claims, and fails closed if credentials are
missing or invalid. The telemetry container therefore needs outbound HTTPS.

Do not include tunnel tokens or Access AUD tags in the repository or Compose file.

## Design and motion

The pages are styled as a television test card. `styles.css` holds the colour,
type and shape tokens. `script.js` covers downloads, live counters and the
screen switcher. `motion.js` is decorative: it draws the cat from
`assets/cat-256.webp` as scan lines, plays the channel-change static and lights
the programme under the guide's "now" line. Pages work without it.

Scroll effects use CSS scroll-driven animations. Browsers without support, narrow
windows and `prefers-reduced-motion` get the same content in a still layout.
The content security policy blocks inline styles, so keep styling in the
stylesheet.

Fonts are self-hosted Latin subsets of Anybody and Schibsted Grotesk (SIL Open
Font License, texts in `assets/fonts/`). Fonts are cached for 30 days, so replace
them under new file names. `assets/og-testcard.png` is the link preview image.

## Images

Screenshots in `assets/app-previews/` are served as AVIF and WebP at 1440 and
2880 pixels wide through `<picture>` elements with explicit dimensions. The
full-size PNGs remain only because the repository README links to them; they
are excluded from the site image by `.dockerignore`. The screenshots predate the
current app UI and should be regenerated; when replacing them, export new
AVIF/WebP files at both widths under new names (images are cached for 30 days)
and update `index.html` and `script.js`.

The admin dashboard reuses `assets/cat.png`; the telemetry Dockerfile copies it
to `admin/cat.png`.
