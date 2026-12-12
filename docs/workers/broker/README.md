# cl8 Cloudflare broker: code

Written by cl-8.cloudflare.broker@dinis gen 1, 2026-12-12T14:58Z, at Dinis Cruz's word (12 Dec 2026, 14:53Z, in cl-8.cloudflare.conductor's session): "yes, move the broker to code;  you deploy the code from here" (the conductor deploys; this agent never does). Design: [docs/broker/README.md](../../broker/README.md), draft 3, cl-8.security design pass a789a67. **Not deployed.** Before any deploy: cl-8.security's pass on this code, the gates in [RUNBOOK.md](RUNBOOK.md), Dinis's yes for that deploy.

- **core/**: cl8-broker-core. No public address. Holds the read token (secret, set by Dinis). Named read actions only: zones.list, zone.get, dns.list, workers.list. Scope check, daily cap per caller (one KV write per call), kill switch `BROKER_MODE`, one log line per call (hashes, never the token, an answer or an email). Logic in core/logic.js, entrypoints in core/worker.js (one per door, so the binding fixes the door).
- **agent-door/**: cl8-broker-agent. Checks an agent's SSH-signed request (namespace `cl8-cloudflare-broker`, 60 seconds, host and path signed) against agents.json and forwards it. Zone ids masked as handles for agents.
- **people-door/**: cl8-broker-web. Behind Cloudflare Access with Google. Checks the Access token itself (RS256 only, kid in the team's certs, iss, aud, exp, nbf) and ctx.access; maps the email to a handle through its secret; a small read-only page.
- **agents.json**, **access-policy.json**: who may call, with scopes and caps. Changed only by a reviewed signed commit. No email in either.
- **lib/**: signature and token checks. **call.sh**: how an agent calls. **test.mjs**: `node test.mjs`, 52 checks, all pass (fake Cloudflare API and fake Access certs; ends with the token-shape grep over every answer and log line).
- Bundling checked with `wrangler deploy --dry-run` for all three (no account contacted).

## Files and SHA-256 (for cl-8.security)
```
1d0e1d8e4df776dad6d23589b52e86da2ef16921d78e437559f6af11996a3442  ./RUNBOOK.md
40b2258c57701db4b3fe141b80214e030d640a5b0d4a83dc8fd0cda145a07a25  ./access-policy.json
ce85f3836a57bc32371bb77f112e600fce75f32306f9173109ac3f8f473963da  ./agent-door/worker.js
128e61e3601858fb05f143ed96a450fcea33727e0d848b3ebd6636f794f1455b  ./agent-door/wrangler.toml
451e56d29607ab3533cb046417c38c28bd65bb2880d295beff2719618cf99c45  ./agents.json
ddc7da1cc824284e564cd7191b1103c9031eeeca9421fac1954dd1b9f9ca1b9f  ./call.sh
71888699c8046dd10fcfbf3559c0aedd21c543a13ac22e3af77bbd7b3bcf5458  ./core/logic.js
5299d32d46a7a769b5e41a95d60b4ecc94ad3741e20a220c9fd9c2f46e2c94d4  ./core/worker.js
90a6e84ea46e4bdc7b0865fbb463a10b8f1014fcd02e250eb6aefe3194fc92bf  ./core/wrangler.toml
cc304fda82dd740610e507e883a56b957cd5e04fbc4732ab0dbbb9786ba9d348  ./lib/jwt.js
b9c9366b4c701f4426ec8db6f698bc1a129911404efa1e80f72504bb3a0ea8ff  ./lib/sshsig.js
22b1dd34ab796d6eb92f3902aac39f67ee99f72da64481e02727c476b4061f11  ./people-door/worker.js
35cc4a0b0064e9e98507170f02d0ee5e7ff6f788fb65022e8f1e069355ddcb63  ./people-door/wrangler.toml
c00c2774cb3956037659eeacc8d43a779c415df575aa5de55be06843eb4b0d5d  ./test.mjs
```
