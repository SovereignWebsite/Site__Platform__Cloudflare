#!/usr/bin/env bash
# Call the broker's agent door with a signed request, as git signs: ssh-keygen with your own key (never printed).
# Usage: bash call.sh <agent-door-url> <agent-id> '<json>'   e.g. bash call.sh https://cl8-broker-agent.<sub>.workers.dev cl-8.cloudflare@dinis '{"action":"zones.list"}'
# Key: $BROKER_SIGNING_KEY, default ~/.sw-secret/signing (made by tools/setup-signing.sh).
set -euo pipefail
URL="${1:?agent door url}"; AGENT="${2:?agent id}"; BODY="${3:?json body}"
KEY="${BROKER_SIGNING_KEY:-$HOME/.sw-secret/signing}"
HOST=$(printf '%s' "$URL" | sed -E 's#^https://([^/]+).*#\1#')
TS=$(date +%s)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
printf 'POST\n%s\n/act\n%s\n%s' "$HOST" "$TS" "$(printf '%s' "$BODY" | sha256sum | cut -d' ' -f1)" > "$T/m"
ssh-keygen -Y sign -q -f "$KEY" -n cl8-cloudflare-broker "$T/m"
curl -sS -X POST "https://$HOST/act" -H 'content-type: application/json' -H "x-agent: $AGENT" -H "x-timestamp: $TS" \
  -H "x-signature: $(base64 -w0 < "$T/m.sig")" --data-binary "$BODY"
echo
