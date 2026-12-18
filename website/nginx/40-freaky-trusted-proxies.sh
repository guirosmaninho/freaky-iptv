#!/bin/sh
# Renders the geo entries for peers allowed to supply Cloudflare client headers
# (CF-Connecting-IP, CF-IPCountry). Set FREAKY_TRUSTED_PROXY_CIDRS to the comma-separated
# addresses or CIDRs of the cloudflared connector(s), e.g. "172.30.0.10/32".
set -eu

out="/tmp/freaky-trusted-proxies.conf"
cidrs="${FREAKY_TRUSTED_PROXY_CIDRS:-}"

: > "$out"
if [ -z "$cidrs" ]; then
  echo "$0: FREAKY_TRUSTED_PROXY_CIDRS is empty; Cloudflare client headers will be ignored."
  exit 0
fi

for cidr in $(printf '%s' "$cidrs" | tr ',' ' '); do
  case "$cidr" in
    *[!0-9A-Fa-f:./]*|'')
      echo "$0: invalid entry in FREAKY_TRUSTED_PROXY_CIDRS: $cidr" >&2
      exit 1
      ;;
  esac
  printf '%s 1;\n' "$cidr" >> "$out"
done
echo "$0: trusting Cloudflare client headers from: $cidrs"
