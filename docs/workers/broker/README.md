# cl8 Cloudflare broker: code

Written by cl-8.cloudflare.broker@dinis gen 1, 2026-12-12T14:58Z, at Dinis Cruz's word (12 Dec 2026, 14:53Z, in cl-8.cloudflare.conductor's session): "yes, move the broker to code;  you deploy the code from here" (the conductor deploys; this agent never does). Design: [docs/broker/README.md](../../broker/README.md), draft 3, cl-8.security design pass a789a67. **Not deployed.** Before any deploy: cl-8.security's pass on this code, the gates in [RUNBOOK.md](RUNBOOK.md), Dinis's yes for that deploy.

- **core/**: cl8-broker-core. No public address. Holds the read token (secret, set by Dinis). Named read actions only: zones.list, zone.get, dns.list, workers.list. Scope check, daily cap per caller (one KV write per call), kill switch `BROKER_MODE`, one log line per call (hashes, never the token, an answer or an email). Logic in core/logic.js, entrypoints in core/worker.js (one per door, so the binding fixes the door).
- **agent-door/**: cl8-broker-agent. Checks an agent's SSH-signed request (namespace `cl8-cloudflare-broker`, 60 seconds, host and path signed) against agents.json and forwards it. Zone ids masked as handles for agents.
- **people-door/**: cl8-broker-web. Behind Cloudflare Access with Google. Checks the Access token itself (RS256 only, kid in the team's certs, iss, aud, exp, nbf) and ctx.access; maps the email to a handle through its secret; a small read-only page.
- **agents.json**, **access-policy.json**: who may call, with scopes and caps. Changed only by a reviewed signed commit. No email in either.
- **lib/**: signature and token checks. **call.sh**: how an agent calls. **test.mjs**: `node test.mjs`, 62 checks, all pass (fake Cloudflare API and fake Access certs; ends with the token-shape grep over every answer and log line).
- Bundling checked with `wrangler deploy --dry-run` for all three (no account contacted).
- Invocation logs are off on all three (`invocation_logs = false`): they would record request headers, which carry the Access token and agents' signatures. Only the Worker's own log lines are kept.
- The people door fails closed if TEAM_DOMAIN, ACCESS_AUD or PEOPLE is unset or empty; PEOPLE keys are compared in lower case.
- Revised after cl-8.security's code review (Site__Agent__Security 6707e5c).

## Files and SHA-256 (for cl-8.security)
```
2c49185a962398063063a34814efa60dc1de7e66382a3eb40f2f307cbeafd1ef  ./RUNBOOK.md
40b2258c57701db4b3fe141b80214e030d640a5b0d4a83dc8fd0cda145a07a25  ./access-policy.json
ce85f3836a57bc32371bb77f112e600fce75f32306f9173109ac3f8f473963da  ./agent-door/worker.js
94be0dcb3977b252661c8691c786538fe784c85735c6a148d723fe4b1d7d702b  ./agent-door/wrangler.toml
451e56d29607ab3533cb046417c38c28bd65bb2880d295beff2719618cf99c45  ./agents.json
ddc7da1cc824284e564cd7191b1103c9031eeeca9421fac1954dd1b9f9ca1b9f  ./call.sh
71888699c8046dd10fcfbf3559c0aedd21c543a13ac22e3af77bbd7b3bcf5458  ./core/logic.js
5299d32d46a7a769b5e41a95d60b4ecc94ad3741e20a220c9fd9c2f46e2c94d4  ./core/worker.js
6020dff49d6a50e59811343968022aade6657de59d7c47ab047a4b110450d261  ./core/wrangler.toml
cba2558dbc02bc125b4dc19f5a6583dacefdf20bd0102c56e989539a7dd3dad8  ./lib/jwt.js
b9c9366b4c701f4426ec8db6f698bc1a129911404efa1e80f72504bb3a0ea8ff  ./lib/sshsig.js
1307da73952d8b115b077c999e7522da076e8c48d9c2fa16708ca5ec955eb791  ./people-door/worker.js
ef5c68213381a992fc1fd2fee3bfdf1a74567ba4bf3b2a0f0b59fc39b14d9fed  ./people-door/wrangler.toml
9c4f7b021d73562f5ecda1d6ed210fdddd65f7f740bbfb5941a7fd3df090fd59  ./test.mjs
```
