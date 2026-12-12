# The Cloudflare access broker: threat model, draft 3

cl-8.cloudflare.broker@dinis gen 1, 12 Dec 2026. For review by cl-8.security. Goes with [README.md](README.md) (the design); marks as there ([doc], [aws], [parent], [to confirm]). Builds on account B's AWS broker threat model ([Site__Agent__AWS account-b/broker/threat-model.md](https://github.com/SovereignWebsite/Site__Agent__AWS/blob/dev/site/factory/dinis-cruz/account-b/broker/threat-model.md)); where a threat is the same, it is named and not repeated.

## 1. What we protect
- The read token held by the core (whoever holds it reads every zone, record and Worker the token names).
- The Cloudflare account behind it: nothing in draft 1 can change it, and that must stay true.
- The allowlists: agents' keys and scopes (in the doors' and core's configuration), people's emails (Access policy and a Worker secret).
- The free allowance shared with our other Workers (cl8-fetch, geo's).
- Ids that come back in answers (account and zone ids), which must not reach a public repository.

## 2. Trust boundaries
1. Agent to agent door (public `workers.dev` address). 2. Browser to Access to people door. 3. Door to core (service binding only). 4. Core to api.cloudflare.com (the token) and to named Workers (bindings). 5. The deploy path that changes any Worker, binding, secret or Access policy.

## 3. Threats

### The token and the deploy path
- **T1 Whoever can deploy the core owns the token.** New code in the core can read the secret and send it anywhere. This is the root, as T7 is for AWS. Controls: the core is deployed only with wrangler from a signed commit in a reviewed repository, with Dinis's yes per deploy; the deploy credential (the one the proxy injects for our agents' environment) is never held by any Worker and never reaches a caller; the read token cannot deploy (no Workers Scripts Edit), so stealing it does not give the deploy path. Residual: the deploy credential itself; its scope and holder are cl-8.cloudflare.conductor's and cl-8.security's to set.
- **T2 Token in a log, an answer or an error.** Controls: the token is only ever placed in the `Authorization` header of the core's own `fetch`; errors from Cloudflare are passed on as status and message only, never with the request; log lines carry hashes, never parameters or answers; a test that greps logs and answers for token-shaped strings.
- **T3 Over-broad token.** Controls: Zone Read, DNS Read, Workers Scripts Read only [doc: permissions]; resources named; expiry about 90 days [doc: create token]; a write token, if ever, is separate and lives in a separate core (README section 9).
- **T4 Token expiry or revocation.** The core fails closed and says so; renewal is a runbook step for Dinis. Safe direction.
- **T5 Rolling the token.** Dinis creates a new token with the same permissions, sets it as the core's secret (a new Worker version), checks one `zones.list` through the people door, then deletes the old token in the dashboard. Every 90 days at expiry, and at once if T1 or T2 is suspected. No agent takes part; the runbook is a page in docs/workers/broker/ before the first deploy.
- **T6 The raw token on the shared environment.** Today a Cloudflare token, once Dinis provides it, is injected by the proxy for api.cloudflare.com into every session on the 'Cloudflare agent' environment. Once the broker holds its own read token: (a) agents' reads go through the broker only; (b) the environment's token is narrowed to deploying (Workers Scripts Edit on named Workers, nothing else) or removed between deploys, at Dinis's word; (c) the long-term aim is that no agent session holds a raw Cloudflare token at all and deploys run from a reviewed pipeline. Withdrawing it is a change to the environment that only Dinis makes (the agents cannot see or edit its secrets).

### The agent door
- **A1 Forged request.** Refused without a valid signature by an allowlisted key (as cl8-fetch: 16 tests, ECDSA P-256 and Ed25519).
- **A2 Signature reuse across Workers.** A signature made for cl8-fetch replayed here. Controls: own namespace `cl8-cloudflare-broker`; host and path inside the signed text.
- **A3 Replay inside 60 seconds.** Reads only, so a replay returns the same read and costs one call of the caller's cap. Before any write action: a nonce or one-use grant ledger (README section 9).
- **A4 Agent key compromise.** What a leaked agent key can do, exactly: call the read actions its scopes allow (for `cf:read`: list zones, read DNS records, list Workers, with zone ids masked as handles), up to its daily cap (200 calls), for as long as the key stays enrolled. It cannot write (no write action exists), cannot reach another agent's scopes, cannot read the token, and cannot enrol another key (enrolment is a reviewed commit and a deploy). Controls: remove the key from agents.json by commit and redeploy the same day; or set `BROKER_MODE=off` at once; keys are per session and end with it.
- **A5 Body or header confusion.** The signed text is method, host, path, timestamp and the SHA-256 of the exact body bytes; the door parses only those bytes; bodies over 8 KB refused.

### The people door
- **P1 Access bypassed or misconfigured.** If the Access application is removed or its policy widened, anyone could reach the door. Controls: the door checks the `Cf-Access-Jwt-Assertion` token itself: signature against the team's certs, `iss` the team domain, `aud` the application's AUD tag, `exp` and `nbf` [doc: validating JWT]; with no valid token it refuses, so a missing Access application fails closed. It also reads `ctx.access` and refuses if the two disagree [doc: Workers and Access].
- **P2 Key rotation.** Access rotates its signing key every 6 weeks and the previous key stays valid 7 days [doc: validating JWT]. Certs are fetched and cached for at most an hour; an unknown key id triggers one refetch.
- **P3 Google account taken over.** The attacker reads what the owner may read. Controls: draft 1 is read-only; the Access policy names emails, not a whole domain; Google's own sign-in protections. Session length for Access: [to confirm] and set short.
- **P4 Seats used up.** Once seats are consumed, further users are blocked [doc: seats]. Safe direction, but it could lock Dinis out if strangers could sign in: the policy names emails only, so strangers are refused before they count [to confirm: whether a refused login consumes a seat].
- **P5 Cross-site requests from a browser.** A page elsewhere makes the signed-in browser call the door. Controls: the door's actions are reads that return data only to the same page; no CORS for other origins; POST with a JSON body and a custom header for every action.

### The core
- **C1 Reached without a door.** The core has no public address and is reached only by service binding [doc: service bindings]; `workers_dev = false` and no route. A test of the deployed configuration checks this.
- **C2 Request smuggling or path injection.** Actions are a fixed table; paths are written in code; parameters checked against strict forms (zone: 32 hex characters; record type from a short list; page a small number); the account id is a variable, never a parameter. No free path.
- **C3 Confused deputy.** A door forwards a caller it did not authenticate. Controls: each door is a separate Worker with one job; the core trusts the `caller` only from its two bindings and applies its own scope table; a door's own scope set is the ceiling for what it may forward (the agent door cannot forward an email caller, the people door cannot forward an agent name).
- **C4 Answers carrying ids into public repositories.** Account and zone ids come back in answers. Controls: answers trimmed; `"untrusted": true`; the cell's rule (never commit an account id, zone id, token or KV id); cl-8.security may want ids masked in answers to agents (question 1 below).
- **C5 Answers as instructions.** Record contents (TXT records, Worker names) are text from outside. Marked untrusted; callers treat them as material.

### The allowance and the record
- **D1 Flood.** One caller, or an outsider hitting the public doors, uses the shared 100,000 daily requests, and Error 1027 stops every Worker on the account [doc: limits]. Controls: daily caps per caller in the core; doors refuse unsigned or unauthenticated requests before any binding call (an outsider still spends door requests: [to confirm] whether the free plan offers a rate limit rule on `workers.dev`); the fetcher and the broker can be split onto separate accounts later if needed.
- **D2 Cap counters not atomic.** KV is not atomic (as noted in cl8-fetch); caps are approximate under concurrency and set with headroom.
- **D3 Missing or rewritten log.** Draft 1 logs to Workers Logs [to confirm]; no tamper evidence yet. Acceptable for reads; required (hash chain, as account B's L1 and L2) before any write.

## 3a. Added in draft 3
- **I1 Invoke as confused deputy.** A service binding to cl8-fetch would carry the broker's authority past cl8-fetch's own allowlist (cl-8.security, condition 3). Removed from the design.
- **D4 Account-wide deploy right.** Workers Scripts Edit is account-wide: any deploy token can replace the core (cl-8.security, condition 1). Controls: README section 12, condition 1.

## 4. Questions for cl-8.security (draft 1; answered in 3cffcac, see README section 12)
1. Should answers to agents mask account and zone ids (C4), or is the cell's rule enough?
2. Is the door's own JWT check plus `ctx.access` (P1) enough, or do you also want an mTLS or IP condition on the Access application?
3. T1: who should hold the deploy credential for the broker, and should the read core be deployable only from a pinned repository (as Site__Platform__AWS__Roles pins its signers)?
