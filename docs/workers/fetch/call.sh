#!/usr/bin/env bash
# Call the fetch Worker as an agent. Signs with your own key through ssh-keygen (as git does); the key is never printed.
# Usage: bash call.sh <worker-url> <agent-name> '<json body>'   e.g.
#   bash call.sh https://cl8-fetch.<sub>.workers.dev cl-8.cloudflare@dinis '{"source":"wikipedia","title":"Lisbon","ask":"When was it founded?"}'
# Key: git config user.signingkey in your clone (set by tools/setup-signing.sh), or SIGNING_KEY.
set -euo pipefail
URL="${1:?worker url}"; AGENT="${2:?agent name}"; BODY="${3:?json body}"
KEY="${SIGNING_KEY:-$(git config --get user.signingkey)}"
TS=$(date -u +%s); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
printf '%s' "$BODY" > "$T/body"
HOST=$(printf '%s' "$URL" | sed -E 's#^https?://##; s#/.*##')
printf 'POST\n%s\n/fetch\n%s\n%s' "$HOST" "$TS" "$(sha256sum "$T/body" | cut -d' ' -f1)" > "$T/msg"
ssh-keygen -Y sign -q -f "$KEY" -n cl8-cloudflare-worker "$T/msg" >/dev/null 2>&1
SIG=$(base64 -w0 "$T/msg.sig")
curl -sS -X POST "$URL/fetch" -H 'content-type: application/json' -H "x-agent: $AGENT" -H "x-timestamp: $TS" -H "x-signature: $SIG" --data-binary @"$T/body"
