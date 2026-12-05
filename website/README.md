# Freaky IPTV website & anonymous telemetry service

This directory contains the public website, privacy policy, anonymous telemetry
API (`telemetry-server/`), and Cloudflare Access-protected admin dashboard
(`admin/`). Download links default to the latest GitHub release and resolve
direct platform installers from the GitHub Releases API in the browser (cached
in `sessionStorage` with automatic fallback to the releases page), so
publishing an application release does not require rebuilding the website.

## Local preview

Serve the static site with live telemetry and the local admin dashboard:

```sh
cd website
TELEMETRY_DEV_BYPASS_ACCESS=1 TELEMETRY_DB_PATH=/tmp/freaky-telemetry.sqlite node telemetry-server/index.cjs
```

In a second terminal (or via Docker Compose), static preview works with:

```sh
cd website
python3 -m http.server 8080 --bind 127.0.0.1
```

`TELEMETRY_DEV_BYPASS_ACCESS=1` is for local development only — never set it in
production. Without Cloudflare Access variables configured, `/admin` and
`/api/v1/admin/*` fail closed with HTTP `503`.

## Docker and Dockhand

`compose.yaml` builds two unprivileged containers:

- `freaky-iptv-site` (`nginx-unprivileged`): serves the static public site and
  proxies `/api/*` and `/admin*` to `freaky-iptv-telemetry` over an internal
  bridge network (`telemetry_internal`). Access logging is disabled for
  `/api/v1/telemetry/` so client IP addresses are never written to disk.
- `freaky-iptv-telemetry` (`node:24-alpine`): zero-dependency Node.js 24 server
  using built-in `node:sqlite` backed by the named volume `telemetry_data`.

`freaky-iptv-site` joins the existing external Docker network
`guirosmaninho-website_guirosmaninho`; set `FREAKY_INGRESS_NETWORK` if your
network has another name. The network must already exist and the Cloudflare
tunnel connectors must be attached to it.

For a Dockhand Git stack, select this repository and branch, use
`website/compose.yaml`, verify that the build context resolves to `website/`,
and configure the environment variables below.

## Cloudflare Access setup (for `/admin`)

1. Open **Cloudflare Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Create an application covering both paths on `freakyiptv.guirosmaninho.com`:
   - `freakyiptv.guirosmaninho.com/admin*`
   - `freakyiptv.guirosmaninho.com/api/v1/admin/*`
   Keep `/`, `/privacy`, `/api/v1/public/stats`, and `/api/v1/telemetry/*` **public** (not behind Access).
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
missing or invalid.

Do not include tunnel tokens or Access AUD tags in the repository or Compose file.
