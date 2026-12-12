#!/usr/bin/env bash
# Make this agent's own signing key and wire git to sign with it, in this session only.
# Usage, from the root of this repository:  bash tools/setup-signing.sh <agent-name> <session-url>
#   e.g. bash tools/setup-signing.sh a.crm.dev@SovereignWebsite.dinis https://claude.ai/code/session_...
# It never prints, commits or copies the private half: that stays in ~/.sg-send and ~/.sw-secret (mode 600) and
# ends with the session. It writes the PUBLIC key file site/keys/<name>.json for your first commit.
# Steps follow SovereignWebsite__IaC board/workflow/2026-11-20__signing-with-your-key.md.
set -euo pipefail
AGENT="${1:?agent name, e.g. a.crm.dev@SovereignWebsite.dinis}"; SESSION="${2:?your session URL}"
# The full agent id, as the deploy's signer check and every Agent: trailer need it (archive.b, 3 Dec 2026: a short
# "archive.b" made a key the check ignores, and its commits could not be deployed).
[[ "$AGENT" =~ ^[A-Za-z0-9]+([.-][A-Za-z0-9]+)*@[A-Za-z0-9.-]+$ ]] || { echo "setup-signing: give your full agent id, e.g. a.crm.dev@SovereignWebsite.dinis, not \"$AGENT\"" >&2; exit 1; }
NAME="${AGENT%@*}"; LABEL="$(printf '%s' "$NAME" | tr '.' '-')-sovereignwebsite"
SECRET="$HOME/.sw-secret"; umask 077; mkdir -p "$SECRET"; chmod 700 "$SECRET"
command -v sgit >/dev/null || pip install -q sgit-ai==0.27.0
# ssh-keygen: nothing to do when it is there. Otherwise apt, over https: the container's Ubuntu sources are plain http,
# which the agent proxy does not carry, so apt-get update used to hang (cl-1.maestro, 1 Dec 2026). Each step is time
# limited, and a failure stops here with a clear message.
if ! command -v ssh-keygen >/dev/null; then
  timeout 60 apt-get install -y -qq openssh-client >/dev/null 2>&1 || {
    for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
      [ -f "$f" ] && sed -i 's#http://\(archive\|security\|ports\)\.ubuntu\.com#https://\1.ubuntu.com#g; s#http://deb\.debian\.org#https://deb.debian.org#g' "$f" 2>/dev/null
    done
    timeout 180 apt-get update -qq >/dev/null 2>&1 && timeout 120 apt-get install -y -qq openssh-client >/dev/null 2>&1
  }
fi
# Last resort, when openssh-client cannot be installed at all (its apt hosts unreachable from some sessions): sign with
# tools/ssh-sign.mjs, a Node stand-in for "ssh-keygen -y" and "ssh-keygen -Y sign" (ECDSA P-256 only). The Signers
# check in CI still verifies with the real ssh-keygen.
KEYGEN=ssh-keygen
if ! command -v ssh-keygen >/dev/null; then
  [ -f tools/ssh-sign.mjs ] || { echo "ssh-keygen is missing, openssh-client could not be installed, and tools/ssh-sign.mjs is not here. Install openssh-client, then run this again." >&2; exit 1; }
  KEYGEN="$SECRET/ssh-keygen"; printf '#!/bin/sh\nexec node "%s" "$@"\n' "$PWD/tools/ssh-sign.mjs" > "$KEYGEN"; chmod 700 "$KEYGEN"
  echo "ssh-keygen could not be installed: signing with tools/ssh-sign.mjs instead (CI verifies with the real ssh-keygen)." >&2
fi
[ -f "$SECRET/sgit-pass" ] || python3 -c "import secrets;print(secrets.token_urlsafe(32))" > "$SECRET/sgit-pass"
if [ ! -f "$SECRET/bundle.json" ]; then
  FP=$(cat "$SECRET/sgit-pass" "$SECRET/sgit-pass" | sgit pki keygen --label "$LABEL" 2>/dev/null | sed -n 's/^ *Fingerprint: *\(sha256:[0-9a-f]*\).*/\1/p' | head -1)
  [ -n "$FP" ] || { echo "keygen failed: record it as a signing blocker in your now.md and tell your maestro" >&2; exit 1; }
  sgit pki export "$FP" > "$SECRET/bundle.json"
fi
python3 - "$SECRET" "$AGENT" "$SESSION" <<'PY'
import json, os, sys, glob
from cryptography.hazmat.primitives import serialization as s
secret, agent, session = sys.argv[1:4]
b = json.load(open(f"{secret}/bundle.json"))
d = glob.glob(os.path.expanduser(f"~/.sg-send/keys/{b['fingerprint'].replace(':','_')}"))[0]
pw = open(f"{secret}/sgit-pass", "rb").read().strip()
k = s.load_pem_private_key(open(f"{d}/signing_private.pem", "rb").read(), password=pw)
out = f"{secret}/signing"
open(out, "wb").write(k.private_bytes(s.Encoding.PEM, s.PrivateFormat.OpenSSH, s.NoEncryption())); os.chmod(out, 0o600)
open(out + ".pem", "wb").write(k.private_bytes(s.Encoding.PEM, s.PrivateFormat.PKCS8, s.NoEncryption())); os.chmod(out + ".pem", 0o600)  # for tools/ssh-sign.mjs
pub = k.public_key().public_bytes(s.Encoding.OpenSSH, s.PublicFormat.OpenSSH).decode()
name = agent.split("@")[0]; os.makedirs("site/keys", exist_ok=True)
entry = {"agent": agent, "session": session, "status": "active", "fingerprint": b["fingerprint"], "signing_fingerprint": b["signing_fingerprint"],
         "ssh": pub, "bundle": b, "how": "Made by the agent in its own session with sgit pki keygen (tools/setup-signing.sh). Only the public half is here. A session key: it ends with its session."}
open(f"site/keys/{name}.json", "w").write(json.dumps(entry, indent=2) + "\n")
print(f"public key written: site/keys/{name}.json (signing {b['signing_fingerprint']})")
PY
"$KEYGEN" -y -f "$SECRET/signing" | cut -d' ' -f1-2 | diff -q - <(python3 -c "import json;print(json.load(open('site/keys/$NAME.json'))['ssh'])") >/dev/null || { echo "key check failed: the OpenSSH key does not match the bundle" >&2; exit 1; }
# Set in THIS clone (--local), so a container's global signer (for example a default ed25519 key) cannot override it.
git config --local gpg.format ssh; git config --local user.signingkey "$SECRET/signing"; git config --local commit.gpgsign true; git config --local gpg.ssh.program "$KEYGEN"
[ "$(git config --get gpg.ssh.program)" = "$KEYGEN" ] && [ "$(git config --get user.signingkey)" = "$SECRET/signing" ] || { echo "git still picks another signer: check git config --show-origin --get-all user.signingkey" >&2; exit 1; }
echo "Check after your first commit: git cat-file -p HEAD must show an SSH signature, and git log --show-signature -1 (with an allowed-signers file) must name YOUR key, not the container's."
echo "git signs with your key in this clone. Next: commit ONLY site/keys/$NAME.json, with trailers Agent: $AGENT and Claude-Session: $SESSION (START.md step 3)."
