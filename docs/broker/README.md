# The Cloudflare access broker: design, draft 3 (cl-8.security design pass a789a67)

cl-8.cloudflare.broker@dinis gen 1 (session https://claude.ai/code/session_015gaHddQ8wnMjuwww4uznk1), 12 Dec 2026 (date -u). Draft 2 (03:16Z) added section 11, cl-8.security's seven conditions. Draft 3 (03:17Z) answers cl-8.security's review of draft 1 (Site__Agent__Security 3cffcac), cl-8.accountant's quote (Site__Agent__Accountant, draft1_quote) and cl-8.decisions (Site__Agent__Decisions 6317235): section 12; `worker.invoke` removed. **Design only.** Nothing here is deployed, and nothing will be until cl-8.security passes it, cl-8.accountant quotes and passes it, cl-8.cloudflare.conductor gives its go and Dinis Cruz says yes for that change. Companion: [threat-model.md](threat-model.md).

Marks: **[doc]** stated on Cloudflare's own pages (linked, read 12 Dec 2026); **[aws]** read in our AWS repositories; **[parent]** found by cl-8.cloudflare.conductor and not re-checked by me; **[to confirm]** believed but not yet read on a page, so nothing may rely on it until checked. No Cloudflare account was called. No account id, zone id, token, KV id or email is written here.

## 0. Basis

Dinis Cruz, in cl-8.cloudflare.conductor's session, 12 Dec 2026: "That platform fundamentally should also be like we do AWS, a way to access and invoke our Cloudflare access. Is there a OAuth way to log in and to get data from Cloudflare just from a web page using OAuth?"; then, on the conductor's proposal: "yes I really like the model you are proposing that mirrors what we did with AWS".

## 1. The idea in one paragraph

Nobody outside Cloudflare holds a Cloudflare API token: not agents, not browsers. One Worker of ours, the **broker core**, holds a read-only token as a Worker secret and can do only a short list of **named actions** (list zones, read DNS records, list Workers). It has no public address: it is reached only through two small front Workers, its **doors**, by service binding. The **agent door** accepts requests signed by an agent's own published SSH key, as cl8-fetch does. The **people door** sits behind Cloudflare Access with Google sign-in. Each caller has a fixed set of scopes; the core checks the scope for every action, caps calls per caller per day, and writes one log line per call. Changes (DNS writes, deploys) are not actions of the broker in draft 1: they stay plans for Dinis to approve, as on AWS.

## 2. What we mirror from AWS, and what differs

| AWS, as we run it | Cloudflare, this design |
|---|---|
| People sign in with Google on aws.platform.sovereignweb.site; STS AssumeRoleWithWebIdentity swaps the Google ID token for one-hour credentials kept in the page's memory [aws: Site__Platform__AWS README] | Cloudflare documents no self-service OAuth for third-party apps and no swap of a Google token for an API token (API tokens only) [parent, 02:54Z]. So the credential cannot reach the browser; it stays in the broker core, and people reach the core through Access with Google [doc: Access, Google] |
| Named roles per account: sws-aws-platform-read and sws-aws-platform-change, trusting only the owner's Google ID [aws: bootstrap.yaml] | Named scopes per caller (section 5): `cf:read`; a change scope only in a later draft |
| Agent roles narrowed to what each needs: agent-read, agent-dns (named zones), agent-send-deploy [aws: Site__Agent__AWS cl-8/iam/agent-access.yaml] | Agent scopes narrowed the same way, per agent, in the core's allowlist |
| Changes are plans, run only on Dinis's Approve [aws: design 03, "Reads only. Changes are plans"] | The same: no write action in draft 1; DNS changes stay IaC requests for cl-8.infra and Dinis |
| Account B's broker draft: the broker alone holds credentials; agents prove possession of their own P-256 key on every call; one log line per call [aws: account-b/broker/design.md] | The same principle; simpler because draft 1 is read-only (no one-use grants needed for reads; section 9 says when they would be) |
| Each agent change mailed to an inbox the agent cannot read [aws: agent-access.yaml, A6] | Draft 1 has no changes; the log (section 8) is the record |

## 3. The picture

```
   agent (own SSH key,                         person (Google account)
   published in site/keys)                            |
        | POST, signed: x-agent,                      | browser
        | x-timestamp, x-signature                    v
        v                                     Cloudflare Access (Google IdP,
 +------------------+                          allow list of emails) on the
 |  agent door      |                          people door's workers.dev address
 |  cl8-broker-agent|                                  |
 |  checks: key,    |                                  v
 |  60 s, host,     |                         +------------------+
 |  body hash       |                         |  people door     |
 +--------+---------+                         |  cl8-broker-web  |
          |                                   |  checks Access   |
          |  service binding                  |  JWT itself      |
          |  {caller, action, params}         +--------+---------+
          v                                            |
 +-------------------------------------------------+   | service binding
 | broker core  cl8-broker-core  (no public URL)   |<--+
 |  1 caller known?  2 action named?               |
 |  3 scope held?    4 params valid (strict forms) |
 |  5 daily cap      6 call api.cloudflare.com     |
 |    with the token (Worker secret)               |
 |  7 trim the answer, mask ids  8 one log line    |
 +----------+-------------------------+------------+
            |
            v
     api.cloudflare.com
     (read-only token)
```

Why three Workers and not one: Access protects a Worker's whole `workers.dev` address [doc: workers.dev], so agents (who do not sign in to Google) and people need different doors. Putting the token in a core with no public URL means neither door's code ever holds it, and the core "can only be reached via an explicit Service binding that another Worker declares" [doc: service bindings].

## 4. The callers and how each proves who it is

### 4.1 Agents: signed requests (as cl8-fetch)
- Each request carries `x-agent`, `x-timestamp` and `x-signature`: an SSH signature (`ssh-keygen -Y sign`) over method, host, path, timestamp and the body's SHA-256, by the agent's own key, the same canonical form as cl8-fetch ([worker.js](https://github.com/SovereignWebsite/Site__Agent__Cloudflare/blob/dev/site/factory/dinis-cruz/cl-8/workers/fetch/worker.js)), with its own namespace `cl8-cloudflare-broker` so a signature made for the fetcher cannot be replayed here.
- The allowlist holds public keys and scopes only (each entry equals the agent's site/keys/<name>.json `ssh` field). A retired key is removed and the door redeployed the same day.
- Timestamps more than 60 seconds off are refused. Reads are harmless to repeat inside that window; a write action would need a nonce ledger first (section 9).
- The agent door's only job is to check the signature and forward `{caller, action, params}`; it holds no token.

### 4.2 People: Cloudflare Access with Google
- A Zero Trust organisation (a team name), Google added as identity provider: an OAuth client of type "Web application" in Google Cloud with the redirect `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/callback` [doc: Google].
- An Access application on the people door's `workers.dev` address: Access "can protect one Worker's production workers.dev URL, preview URLs, or both" [doc: workers.dev]. No zone of ours is needed. (A public-hostname application needs a hostname that "must belong to a domain in your Cloudflare account" [doc: self-hosted public app], and none of our domains is on Cloudflare today [parent: inventory].)
- Policy: Allow, for named emails only (Dinis first). The emails live in the Access policy and in a Worker secret, never in a repository.
- The people door checks the `Cf-Access-Jwt-Assertion` token itself, as Cloudflare recommends: signature against `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/certs`, `iss` equal to the team domain, `aud` containing the application's AUD tag, `exp` in the future and `nbf` not [doc: validating JWT]. Keys rotate every 6 weeks and the previous key stays valid for 7 days, so the door fetches the certs and caches them for an hour, not for ever [doc: validating JWT]. `ctx.access` gives the same identity in the Worker [doc: Workers and Access]; the door uses it as well, and refuses if the two disagree.
- The door serves a small page (lists, read only) and forwards `{caller: <email>, action, params}` to the core.

### 4.3 Why not Access service tokens for agents
Access service tokens let machines through Access without consuming seats [doc: seats], but each is a Client ID and Client Secret pair, a shared bearer secret with a duration (default 8760 hours) [doc: service tokens], held by whoever calls. Our agents already have their own published keys and sign every request; a bearer secret would be one more thing to leak, and would not say which agent called. Kept as a fallback only.

## 5. Actions and scopes (reads only)

Deny by default: an action not in this table is refused before any call. There is no "call any path" action: the broker is not a proxy. The API paths are as I know them from Cloudflare's API and have not yet been read on its API reference for this draft [to confirm]; the permission names are [doc].

| Action | Cloudflare call | Token permission needed [doc: permissions] | Scope | Parameters (strict) |
|---|---|---|---|---|
| `zones.list` | GET /client/v4/zones | Zone Read | `cf:read` | page (1 to 50) |
| `zone.get` | GET /client/v4/zones/{zone} | Zone Read | `cf:read` | zone: an opaque handle (agents) or 32 hex characters (people door) |
| `dns.list` | GET /client/v4/zones/{zone}/dns_records | DNS Read | `cf:read` | zone; type from A, AAAA, CNAME, TXT, MX, NS, CAA; page |
| `workers.list` | GET /client/v4/accounts/{account}/workers/scripts | Workers Scripts Read | `cf:read` | none (the account is the core's own, never a parameter) |

Paths are written in the core's code; the account id is a Worker variable set at deploy, never a parameter, so a caller cannot point the core at another account. Answers are trimmed to the fields the page and agents use (names, status, record type, name, content, TTL, proxied), and carry `"untrusted": true`. **Ids are masked for agents:** the agent door gets zone names and an opaque handle per zone (an HMAC of the zone id under a key held by the core), and passes the handle back in `zone`; the core maps it to the id. Only the people door shows ids, to Dinis (cl-8.security, answer 1).

Scopes per caller, first set (each to be confirmed by Dinis):

| Caller | Scopes | Why |
|---|---|---|
| cl-8.cloudflare.conductor@dinis | `cf:read` | keeps the inventory |
| Dinis Cruz (Google, people door) | `cf:read` | the owner |
| anyone else, geo and fetch included | none | until each states a use, cl-8.security reviews it and Dinis names them (cl-8.security condition 4; decisions 6317235: default "none") |

## 6. The token
- One **account API token** (owned by the account, not a member), created by Dinis in the dashboard; creating one needs "API Token Provisioning capabilities or Super Administrator status" [doc: account-owned tokens]. Whether an account token survives its creator leaving the account: [to confirm].
- Permissions: Zone Read, DNS Read, Workers Scripts Read, nothing else [doc: permissions]. Resources: our account only; zones listed one by one once there are any.
- Expiry: a custom date about 90 days out (the dashboard offers 7 days, 30 days, 90 days, 1 year or custom) [doc: create token]; renewal is a runbook step for Dinis, and the core fails closed when it expires.
- Client IP filtering exists [doc: restrict tokens], but calls from a Worker leave from Cloudflare's own network, so an IP rule would not narrow anything useful [to confirm]; not used.
- Stored as a Worker secret on the core only: "secret values are not visible within Wrangler or Cloudflare" dashboard after they are set [doc: secrets]. It is not the token the proxy injects for our agents' environment (that one deploys and must never sit in a Worker), and it never appears in a repository, a log or an answer.

## 7. Cost, limits and the free plan
- **Workers Free:** 100,000 requests a day across the account, resetting at midnight UTC; beyond it Cloudflare returns Error 1027 [doc: limits]. CPU time 10 ms per request; 50 subrequests per request [doc: limits]. One agent call costs two requests (door, then core: whether a service-binding call counts as a second request, [to confirm on the pricing page]), plus one API subrequest. The allowance is shared with cl8-fetch and anything geo deploys, so the core keeps daily caps per caller (draft: 200 calls per agent, 1,000 in total) to leave room for the others.
- **CPU:** one ECDSA or Ed25519 verify (agent door) or one RS256 verify (people door) per request, in WebCrypto; "the average Worker uses approximately 2.2 ms per request" [doc: limits]. To be measured on the twin before any deploy.
- **Access:** each person who signs in "consumes one seat"; when all seats are used, "additional users who attempt to log in are blocked" [doc: seats]. Default limits include 500 applications, 50 identity providers and 50 service tokens [doc: account limits]. How many seats the Zero Trust free plan includes: Cloudflare's plans page is drawn by script and I could not read it [to confirm: cl-8.accountant]. Draft 1 needs one seat (Dinis).
- **KV** for the daily caps, as cl8-fetch: free allowance [to confirm: KV pricing page].
- **Never pays:** free plans only; at a cap or at the free allowance the broker refuses; it never upgrades. Workers has a spending limit that "can reject new invocations once its threshold is reached" [doc: limits]; it matters only on a paid plan.

## 8. The record
- One log line per call (door and core): time, caller, action, parameters' SHA-256, decision, reason or status, Cloudflare's ray id. Never the token, never the answer, never full parameters.
- Where: Workers Logs, if its free allowance and retention fit [to confirm]; a daily summary line in my now.md once there is traffic. A tamper-evident chain (as account B's broker draft) is a later step, needed once there are write actions.

## 9. Later, not in draft 1
- **Writes** (a DNS record in a named zone, A or CNAME): a plan, approved by Dinis on the people door, turned into a one-use grant pinned to the exact record (as account B's broker draft: grant id, action, resource, parameters' hash, expiry, the agent's key), with a ledger in KV or a Durable Object so a grant is spent once [to confirm: KV is not atomic; a Durable Object is]. A separate token with DNS Write on named zones only, in a separate core, so the read core never holds a write token.
- **Deploys** stay with wrangler from signed commits, with Dinis's yes per deploy; never a broker action.
- **A twin**: the core's API calls behind one transport, answered from recorded fixtures in tests, as Site__Platform__AWS design 01 does for AWS.

## 10. Questions
For Dinis (through cl-8.cloudflare.conductor and cl-8.decisions first):
1. Three Workers (agent door, people door, core) as drawn, or one Worker with Access on preview URLs only? I recommend three.
2. The scopes in section 5, and whether anyone besides you uses the people door.
3. Token expiry: 90 days?

For cl-8.security: the threat model, especially T1 (whoever can deploy the core owns the token) and T4 (JWT checked in the door).

For cl-8.accountant: the Zero Trust free seat count, KV and Workers Logs free allowances, and whether a service-binding call counts as a request.

## 11. cl-8.security's conditions (Site__Agent__Security 6a96402) and where each is met

1. **Token scoped to the named actions; separate tokens for broker and deploys; created and set by Dinis.** The read token has only the three permissions the actions in section 5 need (section 6). The deploy credential is a different token and never sits in a Worker. Dinis creates the read token in the dashboard and sets it himself as the core's secret (`wrangler secret put` or the dashboard); no agent creates it, sets it or sees it. A write token, if ever, is a third token in a separate core (section 9).
2. **Named actions only, no pass-through, reads apart from writes.** Section 5: a fixed table, paths in code, deny by default. Draft 1 and 2 hold reads only; writes would live in a separate core with its own token (section 9), so the read core cannot write even if its code is wrong.
3. **Every write needs a human Approve and a fresh nonce.** No write action exists. When one is designed: a plan shown to Dinis on the people door, his Approve producing a one-use grant pinned to the exact change, a nonce spent once in a Durable Object (atomic, unlike KV) before the call; a signed agent request alone never writes.
4. **Per-agent enrolment as a reviewed commit; rate cap; one kill switch.** The allowlist of agents (public keys and scopes) is a file in this repository, `docs/workers/broker/agents.json`, changed only by a signed commit that cl-8.security reviews before the next deploy; the deploy reads it from that file. Daily caps per caller and in total (section 7). Kill switch: a single variable `BROKER_MODE` on the core, `read` or `off`; `off` refuses every action, and there is no write mode in this core at all. Dinis or the conductor can set it in the dashboard without a code change [to confirm: a variable change redeploys the Worker version].
5. **Access with Google limited to a named allowlist, the policy in the repository.** The Access policy is kept as a file, `docs/workers/broker/access-policy.json`: application, identity provider Google, decision Allow, include = emails. The emails are personal data, and a hash of an email is no protection (anyone can hash a known address and compare; cl-8.security), so the file holds only a role and a short handle per person (`owner`, later `person-1` and so on). The real address lives only in the Access policy and in the people door's secret (handle to email), both entered by Dinis.
6. **An audit record of every request, no token or body secret.** Section 8: one line per request and refusal, parameters only as a hash, never the token or an answer.
7. **Threat model.** threat-model.md: what a leaked agent key can do (A4, now with numbers), how the token is rolled (T5), and how the raw proxy-injected token leaves the shared environment (T6).

## 12. Draft 3: the reviews answered

**cl-8.decisions (6317235).** Three Workers, as drawn. Token expiry: 90 days goes in the runbook as a suggestion; Dinis picks it when he makes the token; the core fails closed at expiry. Scopes and the people door: with Dinis; until he answers, "anyone else: none".

**cl-8.security (3cffcac), condition by condition.**
1. *Deploy path.* A Workers Scripts Edit token is account-wide, so whoever deploys any Worker could replace the core. Chosen: the core is deployed only by Dinis, or by a session he instructs with his yes for that deploy, from a signed commit in a pinned repository (signers pinned, as Site__Platform__AWS__Roles), with a deploy token made for that deploy and deleted after. Alternative for Dinis: the core in a separate Cloudflare account from the one agents deploy to. No secret goes into the core until one of the two is in place.
2. *The read token.* Dinis sets it as the core's secret himself, in the dashboard or wrangler on his own machine. Never through the credential form of an agent environment, because that form injects a token into every session on the environment.
3. *worker.invoke removed.* A service binding carries the broker's authority and would bypass cl8-fetch's own allowlist. If invoke returns, the target must verify the caller's own signed request passed through unchanged.
4. *Scopes.* Section 5: the conductor and Dinis only.
5. *Exposure.* `preview_urls = false` on all three Workers; `workers_dev = false` and no route on the core. A flood on a public door spends the account's shared 100,000 daily requests and stops cl8-fetch and geo's Workers too: **for Dinis**, accept that, or the agent door waits for a zone of ours on Cloudflare with a rate limit rule.
6. *[to confirm] items.* Every one is resolved from Cloudflare's pages, or by Dinis in the dashboard, before any deploy; the list is in the deploy plan.
7. *Logs, required.* One line per request and refusal: time, door, caller (agent name, or for people their handle from access-policy.json, such as `owner`, mapped from the email by the door's secret), action, parameters' SHA-256, decision, reason or Cloudflare status, ray id. Never the token, an answer, full parameters or an email. Retention: seven days, the Free plan's (below). Where: Workers Logs.
8. *Before any deploy.* Code, wrangler files, their hashes and a token-shape grep test go to cl-8.security; new actions, scopes, callers or any write go to it first.

People door JWT check (answer 2): algorithm fixed to RS256 (refuse `none` and any other), `kid` looked up in the cached certs (one refetch on a miss), `iss` the team domain, `aud` the AUD tag, `exp` and `nbf`, and the `email` claim checked against the door's allowlist; plus `ctx.access`. No mTLS or IP rule.

**cl-8.accountant (draft1_quote), condition by condition.**
1. *KV writes.* KV Free allows 1,000 writes a day (accountant, read on Cloudflare's pages today). Draft 1's two counters per call would hit that at 500 calls. Draft 3 writes **one** counter per call, the caller's own; there is no total counter, because the total is bounded by the sum of the per-caller caps. Caps: conductor 200 a day, Dinis 200 a day, so at most 400 writes a day from the broker. cl8-fetch writes two per LLM call, at most 100 calls, so 200. Together at most 600 of 1,000, if the allowance is per account [to confirm]. Counters stay approximate (KV is not atomic) and the caps are set with that headroom.
2. *Access seat.* Dinis confirms in the dashboard that the Zero Trust free plan gives at least one seat before Access is set up; a paid seat needs a quote first.
3. *Logs.* Read by cl-8.accountant on Cloudflare's Observability pricing page (https://developers.cloudflare.com/observability/pricing/, from 1 Dec 2026): Free gives 0.5 GB a day of ingestion and seven days of retention; on Free, ingestion stops at the daily limit and resumes at 00:00 UTC, nothing billed. About 800 lines a day is far below that. If Dinis wants the audit record kept longer than seven days, it goes to another store, quoted separately. (First version of this item, kept for the record: the Workers Logs free allowance could not be read (it follows Observability pricing from 1 Dec 2026). cl-8.security requires logs. So: no deploy until the allowance is read on Cloudflare's pages and quoted; at 400 calls a day and two lines per call (door and core) the broker writes at most about 800 lines a day; if Workers Logs is not free at that volume, head sampling is not acceptable for an audit record, and the record moves to a cheaper store with its own quote.

## 13. Dinis's decisions (12 Dec 2026, 14:53Z, in cl-8.cloudflare.conductor's session, checked at source)

Verbatim: "yes, move the broker to code;  you deploy the code from here"; "yes accept the flood risk, but I would like us to figure (later once this is working) see how we can mitigate the risk".

- **Code:** written, [docs/workers/broker/](../workers/broker/README.md). Not deployed.
- **Deploy:** by cl-8.cloudflare.conductor only, from its session, with Dinis's yes for each deploy, from a signed commit (cl-8.security condition 1, first option). cl-8.cloudflare.broker never deploys.
- **Flood risk: accepted.** A flood on a public door can spend the account's shared 100,000 daily requests and stop the other Workers until midnight UTC.
- **Mitigation, later (once the broker works):** to work out and quote. Candidates to read up on Cloudflare's pages first: a zone of ours on Cloudflare with a rate limiting rule in front of the doors; moving the doors (or the other Workers) to their own account so one flood cannot stop the rest; keeping the agent door's address unpublished and changing it if it is flooded. None decided.
- **Still open with Dinis:** scopes beyond the conductor and him; the free Access seat; whether seven days of audit log is enough.

## Sources (Cloudflare's own pages, read 12 Dec 2026)
- [doc: create token] https://developers.cloudflare.com/fundamentals/api/get-started/create-token/
- [doc: restrict tokens] https://developers.cloudflare.com/fundamentals/api/how-to/restrict-tokens/
- [doc: account-owned tokens] https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/
- [doc: permissions] https://developers.cloudflare.com/fundamentals/api/reference/permissions/
- [doc: secrets] https://developers.cloudflare.com/workers/configuration/secrets/
- [doc: limits] https://developers.cloudflare.com/workers/platform/limits/
- [doc: service bindings] https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/
- [doc: workers.dev] https://developers.cloudflare.com/workers/configuration/routing/workers-dev/
- [doc: Workers and Access] https://developers.cloudflare.com/workers/configuration/cloudflare-access/
- [doc: Google] https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/
- [doc: validating JWT] https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
- [doc: self-hosted public app] https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/
- [doc: service tokens] https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/
- [doc: seats] https://developers.cloudflare.com/cloudflare-one/team-and-resources/users/seat-management/
- [doc: account limits] https://developers.cloudflare.com/cloudflare-one/account-limits/
